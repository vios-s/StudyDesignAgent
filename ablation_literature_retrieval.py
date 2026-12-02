"""
ablation_literature_retrieval.py

Retrieval-matched baseline: the GPT-5.4 baseline (evaluation/gpt54_baseline.py) plus the full texts of the studies
SDA included in the paired run. Its difference from the GPT-5.4 baseline can therefore only come from the literature,
and its difference from SDA from SDA's structured extraction and causal modules.

Everything else is the GPT-5.4 baseline's: the same system prompt (task wording, the three steps, the selection
rule), research question, dataset name, model, temperature, output schema, retries and output files. The user message
starts with the studies, followed by the GPT-5.4 baseline's user message and one paragraph on how to use the studies
(USE_STUDIES): as a researcher would ask, without SDA's per-paper extraction. Each variable entry adds the PMIDs of the
studies that support it (supporting_papers). The harmonisation judge never sees them: it reads only names,
definitions and components.

Studies: the papers that passed SDA's full-text screening in the paired run (its fulltext_screen_*_included.csv), as
the text SDA's variable extraction read: the full text saved by full-text screening, with the reference list removed
by the same function (pubmed_tools.strip_references). A full text saved as a web page also has its HTML markup
removed (strip_html_markup): the words are kept, but markup made up most of the tokens of such a page, and here all
studies share one request where SDA reads one paper per request. SDA's extracted variables, knowledge cards, timing
labels and DAG are not given. Each run is paired with one SDA run and reads that run's papers, in an order shuffled per run
(the seed is recorded). If the papers of any run exceed the input budget, nothing is sent.

Outputs:
  <out-dir>/<SDA run name>/  the GPT-5.4 baseline's files (gpt54_baseline_adjustment_final.json,
        gpt54_baseline_causal_set.json, gpt54_baseline_run.json), with supporting_papers in each variable; the run
        record adds the paired SDA run and the papers in the order they were given
  <out-dir>/literature_retrieval_summary.json  the GPT-5.4 baseline's counts per run, plus papers and citations

Usage (from the repo root):
    python ablation_literature_retrieval.py \
        --question "Estimate the effect of prophylactic antibiotic use on antibiotic resistance in women with rUTIs." \
        --dataset "SAIL Databank" \
        --metadata-db metadata_database/sail_db/sail_metadata.db \
        --sda-runs test_results/case1/v1 test_results/case1/v2 test_results/case1/v3 test_results/case1/v4 \
                   test_results/case1/v5 \
        --slug prophylactic_antibiotic_use_antibiotic_resistance \
        --out-dir test_results/case1/ablation_literature_retrieval
    python evaluation/evaluate_harmonisation.py --reference evaluation/reference_dictionaries/case1.json \
        --run test_results/case1/ablation_literature_retrieval/v1
"""

import argparse
import csv
import glob
import html
import json
import os
import random
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import tiktoken
from dotenv import load_dotenv
from openai import OpenAI
from pydantic import Field

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "evaluation"))
import gpt54_baseline as baseline  # noqa: E402
from evaluate_harmonisation import PROVIDERS, default_provider  # noqa: E402
from pubmed_tools import strip_references  # noqa: E402

SUMMARY_FILE = "literature_retrieval_summary.json"
# GPT-5.4 has a 1,050,000-token context window and up to 128,000 output tokens
MAX_INPUT_TOKENS = 900_000
SUPPORTING_PAPERS = ("PMIDs of the studies in the user message that support this variable, as given in their "
                     "headers; empty if none does")
HTML_PAGE = re.compile(r"<(?:!doctype html|html|head|body|div)\b", re.I)


class LiteratureStepVariable(baseline.StepVariable):
    supporting_papers: list[str] = Field(description=SUPPORTING_PAPERS)


class LiteratureVariable(baseline.BaselineVariable):
    supporting_papers: list[str] = Field(description=SUPPORTING_PAPERS)


def _same_field(name: str):
    """The GPT-5.4 baseline's description of an output field."""
    return Field(description=baseline.BaselineOutput.model_fields[name].description)


class LiteratureOutput(baseline.BaselineOutput):
    adjustment_set: list[LiteratureStepVariable] = _same_field("adjustment_set")
    selection_variables: list[LiteratureStepVariable] = _same_field("selection_variables")
    variables: list[LiteratureVariable] = _same_field("variables")


def strip_html_markup(text: str) -> str:
    """The words of a full text saved as a web page: scripts, styles and the page head dropped, tags removed,
    entities decoded and whitespace collapsed. Any other text is returned unchanged."""
    if not HTML_PAGE.search(text[:5000]):
        return text
    text = re.sub(r"(?is)<(script|style|noscript|svg|head)\b.*?</\1\s*>", " ", text)
    text = html.unescape(re.sub(r"(?s)<[^>]+>", " ", text))
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r" *\n\s*", "\n", text).strip()


def clean_pmid(value) -> str:
    """A PMID without the ".0" it gains when an id column is read back as numbers."""
    return re.sub(r"\.0+$", "", str(value).strip())


def source_papers(sda_run: str, slug: str | None) -> set | None:
    """PMIDs of the papers the run's extracted variables and DAG nodes come from; None if it has neither file."""
    files = [path for kind in ("raw", "dag")
             for path in glob.glob(os.path.join(sda_run, f"extracted_variables_{slug or '*'}_{kind}.json"))]
    if not files:
        return None
    pmids = set()
    for path in files:
        with open(path, encoding="utf-8") as f:
            for entry in json.load(f):
                pmids.update(clean_pmid(p) for p in [entry.get("paper_id"), *(entry.get("paper_ids") or [])] if p)
    return pmids


def included_papers(sda_run: str, slug: str | None) -> list[dict]:
    """The papers SDA's variable extraction read in this run, in the order of its included list: pmid, title, text
    (the saved full text without its reference list or HTML markup) and whether markup was removed. Papers without
    saved text cannot be given, and every paper the run's variables come from must be among those given."""
    pattern = f"fulltext_screen_{slug or '*'}_included.csv"
    files = sorted(glob.glob(os.path.join(sda_run, pattern)))
    if len(files) != 1:
        raise FileNotFoundError(f"Expected one {pattern} in {sda_run}, found {files}; pass --slug")
    with open(files[0], encoding="utf-8-sig", newline="") as f:
        included = [r for r in csv.DictReader(f) if (r.get("id") or "").strip()]
    with open(files[0][: -len("_included.csv")] + "_details.json", encoding="utf-8") as f:
        screened = {clean_pmid(r["id"]): r for r in json.load(f)["screening_results"]}
    papers, missing = [], []
    for row in included:
        pmid = clean_pmid(row["id"])
        fulltext = screened.get(pmid, {}).get("fulltext")
        sda_text = strip_references(fulltext) if isinstance(fulltext, str) else ""
        text = strip_html_markup(sda_text)
        if text:
            papers.append({"pmid": pmid, "title": (row.get("title") or "").strip(), "text": text,
                           "html_markup_removed": text != sda_text})
        else:
            missing.append(pmid)
    if missing:
        raise ValueError(f"{sda_run}: no saved full text for included paper(s) {missing}")
    sources = source_papers(sda_run, slug)
    if sources is None:
        print(f"  {sda_run}: no extracted_variables_*_raw.json or *_dag.json found; the papers given were not "
              f"checked against the papers its variables come from")
    else:
        not_given = sorted(sources - {p["pmid"] for p in papers})
        if not_given:
            raise ValueError(f"{sda_run}: the run's variables come from paper(s) not among those given: {not_given}")
    return papers


USE_STUDIES = ("Use the studies above as evidence when you choose the variables. Consider the variables they adjusted "
               "for, matched on or restricted to, or discussed as confounders, and the reasons they give, and judge "
               "whether each applies to this research question and target dataset. Combine this evidence with your "
               "own knowledge. For each variable, give the studies that support it in supporting_papers.")


def build_user_prompt(question: str, dataset: str, papers: list[dict]) -> str:
    """The studies, then the GPT-5.4 baseline's user message and how to use the studies. The request follows the
    long input rather than preceding it only, so it is not hundreds of thousands of tokens away from the answer."""
    studies = "\n\n".join(f"<study pmid=\"{p['pmid']}\">\n{p['title']}\n\n{p['text']}\n</study>" for p in papers)
    return (f"<studies>\nThe {len(papers)} studies below were identified as relevant to the research question that "
            f"follows.\n\n{studies}\n</studies>\n\n{baseline.build_user_prompt(question, dataset)}\n\n{USE_STUDIES}")


def citation_counts(run_dir: str, pmids: list[str]) -> dict:
    """How the final variables cite the given studies (PMIDs compared by their digits)."""
    with open(os.path.join(run_dir, baseline.FINAL_SET_FILE), encoding="utf-8") as f:
        nodes = json.load(f)

    def digits(pmid) -> str:
        return re.sub(r"\D", "", clean_pmid(pmid))

    cited = {digits(p) for n in nodes for p in n.get("supporting_papers", [])} - {""}
    given = {digits(p) for p in pmids}
    return {
        "variables_with_supporting_papers": sum(bool(n.get("supporting_papers")) for n in nodes),
        "papers_cited": len(cited & given),
        "unknown_pmids_cited": sorted(cited - given),
    }


def main():
    parser = argparse.ArgumentParser(description="Retrieval-matched baseline: the GPT-5.4 baseline plus the full "
                                                 "texts of the studies SDA included in the paired run.")
    parser.add_argument("--question", required=True, help="research question, exactly as given to the GPT-5.4 baseline")
    parser.add_argument("--dataset", required=True, help="target dataset name, as given to the GPT-5.4 baseline")
    parser.add_argument("--metadata-db", help="metadata DB for the field check (never sent to the model)")
    parser.add_argument("--sda-runs", nargs="+", required=True, help="SDA run folders; one baseline run each")
    parser.add_argument("--slug", help="<exposure>_<outcome> of the fulltext_screen_*_included.csv to read, when a "
                                       "run folder holds more than one")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--seed", default="0", help="seed of the paper order, combined with the SDA run name")
    parser.add_argument("--temperature", type=float, default=0.2, help="default 0.2, as for the GPT-5.4 baseline")
    parser.add_argument("--provider", choices=sorted(PROVIDERS), default=default_provider(),
                        help="default: LLM_PROVIDER, else openrouter")
    parser.add_argument("--model", help="default: gpt-5.4 on the chosen provider")
    parser.add_argument("--max-input-tokens", type=int, default=MAX_INPUT_TOKENS,
                        help=f"input budget per request, counted with o200k_base (default {MAX_INPUT_TOKENS:,})")
    parser.add_argument("--overwrite", action="store_true", help="rerun runs that already succeeded")
    args = parser.parse_args()

    # Paper order and input size of every run, checked before anything is sent
    encoding = tiktoken.get_encoding("o200k_base")
    jobs = []
    for sda_run in args.sda_runs:
        name = os.path.basename(os.path.normpath(sda_run))
        papers = included_papers(sda_run, args.slug)
        order_seed = f"{args.seed}:{name}"
        random.Random(order_seed).shuffle(papers)
        user_prompt = build_user_prompt(args.question, args.dataset, papers)
        tokens = len(encoding.encode(baseline.SYSTEM_PROMPT + user_prompt, disallowed_special=()))
        jobs.append({"name": name, "sda_run": os.path.relpath(sda_run), "papers": papers, "order_seed": order_seed,
                     "user_prompt": user_prompt, "input_tokens": tokens})
        stripped = sum(p["html_markup_removed"] for p in papers)
        print(f"  {name}: {len(papers)} papers ({stripped} web page(s) without HTML markup), "
              f"about {tokens:,} input tokens")
    over = [(j["name"], j["input_tokens"]) for j in jobs if j["input_tokens"] > args.max_input_tokens]
    if over:
        sys.exit(f"Input over --max-input-tokens {args.max_input_tokens:,} for {over}; nothing was sent")

    load_dotenv()
    base_url, key_env, default_model = PROVIDERS[args.provider]
    settings = {"provider": args.provider, "base_url": base_url, "model": args.model or default_model,
                "temperature": args.temperature}
    client = OpenAI(base_url=base_url, api_key=os.getenv(key_env), max_retries=8, timeout=900)
    field_names = baseline.load_field_names(args.metadata_db) if args.metadata_db else None
    print(f"Retrieval-matched baseline: {settings['model']} via {args.provider}, {len(jobs)} runs, "
          f"temperature {args.temperature}")

    def run(job: dict) -> str:
        run_dir = os.path.join(args.out_dir, job["name"])
        record_path = os.path.join(run_dir, baseline.RUN_RECORD_FILE)
        if not args.overwrite and os.path.exists(record_path):
            with open(record_path, encoding="utf-8") as f:
                if json.load(f).get("status") == "success":
                    print(f"  {run_dir}: kept (use --overwrite to rerun)")
                    return run_dir
        record_extra = {
            "baseline": "retrieval-matched (GPT-5.4 baseline + full texts of the studies SDA included)",
            "sda_run": job["sda_run"],
            "paper_order_seed": job["order_seed"],
            "papers": [{"pmid": p["pmid"], "title": p["title"], "html_markup_removed": p["html_markup_removed"]}
                       for p in job["papers"]],
            "input_tokens_o200k": job["input_tokens"],
        }
        baseline.run_once(client, settings, job["user_prompt"], run_dir, field_names,
                          output_model=LiteratureOutput, record_extra=record_extra)
        return run_dir

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        run_dirs = list(pool.map(run, jobs))
    runs = []
    for job, run_dir in zip(jobs, run_dirs):
        r = {"sda_run": job["sda_run"], "papers": len(job["papers"]), "input_tokens_o200k": job["input_tokens"],
             **baseline.summarise_run(run_dir)}
        if r["status"] == "success":
            r.update(citation_counts(run_dir, [p["pmid"] for p in job["papers"]]))
            print(f"  {run_dir}: step 1 {r['step1_adjustment_set']} adjustment variables; final {r['variables']} "
                  f"variables ({r['selection']} selection, {r['confounder']} confounder, {r['replacements']} "
                  f"replacements, {len(r['unmeasured_confounders'])} unmeasured); "
                  f"{r['variables_with_supporting_papers']} cite a study; {r['papers_cited']}/{r['papers']} studies "
                  f"cited" + (f"; unknown PMIDs {r['unknown_pmids_cited']}" if r["unknown_pmids_cited"] else ""))
        runs.append(r)

    summary = {
        "created": datetime.now().isoformat(timespec="seconds"),
        "question": args.question,
        "dataset": args.dataset,
        "metadata_db": os.path.relpath(args.metadata_db) if args.metadata_db else None,
        "settings": settings,
        "system_prompt_sha256": baseline.sha256(baseline.SYSTEM_PROMPT),
        "runs": runs,
    }
    with open(os.path.join(args.out_dir, SUMMARY_FILE), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)
    failed = [r["run_dir"] for r in runs if r["status"] == "error"]
    print(f"\nSummary: {os.path.join(args.out_dir, SUMMARY_FILE)}"
          + (f"\nFailed runs (rerun the same command to retry them): {failed}" if failed else ""))


if __name__ == "__main__":
    main()
