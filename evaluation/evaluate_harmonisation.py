"""
evaluation/evaluate_harmonisation.py

Compares one run's final adjustment set with a reference variable dictionary, following
Supplementary Note 1. An LLM judge applies the matching rules (exact, synonym, child concept,
parent concept) in several independent runs; each method-reference pair is accepted by majority vote,
and concept-level harmonisation is done in code. Rows the runs disagree on, and method-reference pairs
the judge could not decide from the method variable's definition, are flagged for expert review.

Any method can be evaluated (SDA, the GPT-5.4 baseline, an ablation) if its output is in the format of
SDA's *_adjustment_final.json; the outputs call its variables "method" variables.

The judge sees the variables as "candidate variables" only: not which system produced them, nor their
role in the adjustment set. Reference and candidate variables are shuffled in each run.

Outputs (in the folder of the run's final adjustment set unless --out-dir is given):
  harmonisation_table.csv     comparison table in the layout of the Supplementary Tables, with vote
                              counts, review flags and empty columns for the expert's decision
  harmonisation_metrics.json  matched, reference-only and method-only variables, recall and precision,
                              and the raw judgements of every run

Usage (from the repo root):
    python evaluation/evaluate_harmonisation.py --reference evaluation/reference_dictionaries/case2.json \
        --run test_results/case2/v3
"""

import argparse
import csv
import glob
import json
import os
import random
import re
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from dotenv import load_dotenv
from openai import OpenAI

# provider -> (base URL, API key variable, judge model)
PROVIDERS = {
    "openrouter": ("https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "openai/gpt-5.4"),
    "elm": ("https://elm.edina.ac.uk/api/v1", "OPENAI_API_KEY", "gpt-5.4"),
}
RULES = ("exact", "synonym", "child", "parent")


def default_provider() -> str:
    """The provider LLM_PROVIDER selects (environment or .env; default openrouter), as for the pipeline's models."""
    load_dotenv()
    provider = (os.getenv("LLM_PROVIDER") or "openrouter").strip().lower()
    if provider not in PROVIDERS:
        raise ValueError(f"LLM_PROVIDER={provider!r}; expected one of {sorted(PROVIDERS)}")
    return provider
TABLE_FIELDS = [
    "reference_variable", "method_variable", "method_design_roles", "matching_result", "rule", "votes",
    "review", "review_reason", "judge_reason", "expert_decision", "expert_note",
]

JUDGE_SYSTEM_PROMPT = """You harmonise the variables of a proposed adjustment set ("candidate variables") with a reference variable dictionary, following a pre-specified procedure.

For each candidate variable, decide which reference variables it matches. A pair matches if it meets one of these rules; the rules are applied in order, so report the first rule that applies:
(i) exact: the same variable name after normalisation for spelling, capitalisation, word order, singular and plural forms, and abbreviations.
(ii) synonym: a different term with the same definition. Two variables have the same definition when they are the same construct for the same person, however each is measured or coded (for example a count or a presence, the most recent value or a frequency, another look-back window or other categories).
(iii) child: the candidate variable is a constituent of a composite reference variable, as listed in the reference variable's constituents or included in its definition.
(iv) parent: the candidate variable is a composite that explicitly specifies the reference variable as one of its constituents, either in its child variables or in its definition. A child variable that matches the reference variable by rule (i) or (ii) specifies it explicitly, however vague the candidate's definition is.

A candidate variable can match several reference variables (for example, a composite that specifies two reference variables as constituents matches both), and several candidate variables can match the same reference variable. A candidate that meets none of the rules for a reference variable does not match it, even if the two are related or correlated.
Judge each candidate from its name, definition and child variables, and each reference variable from its name, aliases, definition and constituents. Decide each candidate-reference pair separately: report every match the rules support, even if other pairs of the same candidate cannot be decided. If a candidate's definition is too vague to decide whether it matches a reference variable, list that reference variable under "unclear" instead of "matches".

Return a JSON object with one judgement per candidate variable, using the names exactly as given:
{"judgements": [{"candidate": "<candidate name>", "matches": [{"reference": "<reference name>", "rule": "exact|synonym|child|parent"}], "unclear": ["<reference name>"], "reason": "<one sentence>"}]}
Use an empty "matches" list for a candidate that matches no reference variable, and an empty "unclear" list when every pair could be decided."""


def load_reference(path: str) -> dict:
    """The reference variables as the judge sees them. Their "measurement" (how the reference study measured
    or coded each variable) is left out: it is not part of the definition, and a different coding of the
    same construct is still the same variable."""
    with open(path, encoding="utf-8") as f:
        ref = json.load(f)
    variables = [{
        "name": v["name"],
        "aliases": v.get("aliases", []),
        "definition": v.get("definition", ""),
        "constituents": [c["name"] if isinstance(c, dict) else str(c) for c in v.get("constituents", [])],
    } for v in ref["variables"]]
    return {"research_question": ref.get("research_question", ""), "variables": variables}


def find_final_set(run: str) -> str:
    """The run's final adjustment set: the given file, or the *_adjustment_final.json in the given folder."""
    if os.path.isfile(run):
        return run
    files = sorted(glob.glob(os.path.join(run, "*_adjustment_final.json")))
    if len(files) != 1:
        raise FileNotFoundError(f"Expected one *_adjustment_final.json in {run}, found {files}")
    return files[0]


def design_roles(node: dict) -> list:
    """Why the variable is in the set; runs made before "design_roles" existed mark eligibility
    variables by a selection_variable role without the covariate role."""
    if node.get("design_roles"):
        return node["design_roles"]
    roles = node.get("roles") or []
    return ["selection"] if "selection_variable" in roles and "covariate" not in roles else ["confounder"]


def load_candidates(final_json: str) -> list:
    with open(final_json, encoding="utf-8") as f:
        nodes = json.load(f)
    return [{
        "name": n["variable"],
        "definition": (n.get("knowledge_card") or "").strip(),
        "child_variables": [c["variable"] if isinstance(c, dict) else str(c) for c in n.get("children") or []],
        "design_roles": design_roles(n),
    } for n in nodes]


def _lookup(names: list) -> dict:
    """Case- and whitespace-insensitive lookup, so a name the judge reformats still resolves."""
    return {re.sub(r"\s+", " ", n).strip().casefold(): n for n in names}


def _resolve(lookup: dict, name) -> str | None:
    return lookup.get(re.sub(r"\s+", " ", str(name or "")).strip().casefold())


def judge_once(client: OpenAI, model: str, reference: dict, candidates: list, seed: int) -> dict:
    """One judge run: {candidate: {"matches": {reference: rule}, "unclear": [reference], "reason": str}}, with
    "unresolved": [name] when the judge named reference variables that are not in the dictionary."""
    rng = random.Random(seed)
    refs, cands = list(reference["variables"]), [{k: c[k] for k in ("name", "definition", "child_variables")}
                                                  for c in candidates]
    rng.shuffle(refs)
    rng.shuffle(cands)
    payload = {"research_question": reference["research_question"],
               "reference_variables": refs, "candidate_variables": cands}
    response = client.chat.completions.create(
        model=model,
        messages=[{"role": "system", "content": JUDGE_SYSTEM_PROMPT},
                  {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=1)}],
        response_format={"type": "json_object"},
    )
    content = response.choices[0].message.content or ""
    match = re.search(r"\{.*\}", content, re.DOTALL)
    data = json.loads(match.group()) if match else {}

    ref_lookup = _lookup([r["name"] for r in reference["variables"]])
    # A constituent named in place of its composite reference variable stands for that composite (rule iii)
    constituent_of = {k: r["name"] for r in reference["variables"] for c in r["constituents"]
                      for k in [re.sub(r"\s+", " ", c).strip().casefold()]}
    cand_lookup = _lookup([c["name"] for c in candidates])

    def reference_of(entry) -> tuple[str | None, bool]:
        """(reference variable, named by one of its constituents) for an entry given as a name or {"reference": name}."""
        name = entry.get("reference") if isinstance(entry, dict) else entry
        ref = _resolve(ref_lookup, name)
        if ref is None and isinstance(name, str):
            ref = constituent_of.get(re.sub(r"\s+", " ", name).strip().casefold())
            return ref, ref is not None
        return ref, False

    judged = {}
    for j in data.get("judgements", []):
        cand = _resolve(cand_lookup, j.get("candidate"))
        if cand is None:
            print(f"  run {seed}: unknown candidate {j.get('candidate')!r} ignored")
            continue
        # A reference name that does not resolve is kept for review rather than dropped
        matches, unresolved = {}, []
        for m in j.get("matches") or []:
            ref, via_constituent = reference_of(m)
            if ref is None:
                print(f"  run {seed}: unknown reference variable {m!r} flagged for review")
                unresolved.append(str(m.get("reference") if isinstance(m, dict) else m))
                continue
            rule = m.get("rule") if isinstance(m, dict) else None
            matches[ref] = "child" if via_constituent else rule if rule in RULES else "unspecified"
        unclear = j.get("unclear") or []
        if not isinstance(unclear, list):
            print(f"  run {seed}: unclear for {cand!r} is not a list of reference variables: {unclear!r}")
            unclear = []
        unclear_refs = []
        for entry in unclear:
            ref, _ = reference_of(entry)
            if ref is None:
                print(f"  run {seed}: unknown reference variable {entry!r} flagged for review")
                unresolved.append(str(entry.get("reference") if isinstance(entry, dict) else entry))
            elif ref not in matches and ref not in unclear_refs:
                unclear_refs.append(ref)
        judged[cand] = {"matches": matches, "unclear": unclear_refs, "reason": str(j.get("reason", ""))}
        if unresolved:
            judged[cand]["unresolved"] = list(dict.fromkeys(unresolved))
    # A candidate the judge left out is flagged for review rather than counted as a non-match
    for c in candidates:
        if c["name"] not in judged:
            print(f"  run {seed}: no judgement for {c['name']!r}")
            judged[c["name"]] = {"matches": {}, "unclear": [], "missing": True,
                                 "reason": "missing from the judge's output"}
    return judged


def harmonise(judgements: list, reference: dict, candidates: list, threshold: int) -> tuple:
    """Majority vote per (candidate, reference) pair, then concept-level harmonisation.

    Returns (table rows, metrics). A reference variable is matched if at least one candidate is
    accepted for it, so candidates matching constituents of one composite count once, and a parent
    concept counts once for each reference variable it covers (Supplementary Note 1, step 3).
    """
    runs = len(judgements)
    ref_names = [r["name"] for r in reference["variables"]]
    cand_by_name = {c["name"]: c for c in candidates}

    pair_votes, rule_votes, pair_reason = Counter(), defaultdict(Counter), {}
    unclear, missing, no_match_votes, ref_hit_runs, no_match_reason = Counter(), Counter(), Counter(), Counter(), {}
    unresolved = defaultdict(Counter)
    for run in judgements:
        refs_hit = set()
        for cand, j in run.items():
            missing[cand] += j.get("missing", False)
            unresolved[cand].update(j.get("unresolved", []))
            for ref in j["unclear"]:
                unclear[(cand, ref)] += 1
                pair_reason.setdefault((cand, ref), j["reason"])
            if not j["matches"]:
                no_match_votes[cand] += 1
                no_match_reason.setdefault(cand, j["reason"])
            for ref, rule in j["matches"].items():
                pair_votes[(cand, ref)] += 1
                rule_votes[(cand, ref)][rule] += 1
                pair_reason.setdefault((cand, ref), j["reason"])
                refs_hit.add(ref)
        ref_hit_runs.update(refs_hit)
    accepted = {pair for pair, n in pair_votes.items() if n >= threshold}

    def row(ref, cand, result, rule, votes, reasons, judge_reason):
        return {
            "reference_variable": ref, "method_variable": cand,
            "method_design_roles": "+".join(cand_by_name[cand]["design_roles"]) if cand else "",
            "matching_result": result, "rule": rule, "votes": votes,
            "review": "yes" if reasons else "", "review_reason": "; ".join(reasons),
            "judge_reason": judge_reason, "expert_decision": "", "expert_note": "",
        }

    def missing_reason(cand):
        return [f"missing from the judge's output in {missing[cand]}/{runs} runs"] if missing[cand] else []

    def unresolved_reason(cand):
        return [f"judge named an unknown reference variable in {n}/{runs} runs: {name!r}"
                for name, n in unresolved[cand].items()]

    rows = []
    for ref in ref_names:
        matched = [c for c in cand_by_name if (c, ref) in accepted]
        for cand in matched:
            n = pair_votes[(cand, ref)]
            reasons = ([f"votes split ({n}/{runs})"] if n < runs else []) + \
                      ([f"unclear in {unclear[(cand, ref)]}/{runs} runs"] if unclear[(cand, ref)] else []) + \
                      missing_reason(cand) + unresolved_reason(cand)
            rows.append(row(ref, cand, "Matched", rule_votes[(cand, ref)].most_common(1)[0][0],
                            f"{n}/{runs}", reasons, pair_reason[(cand, ref)]))
        if not matched:
            minority = [f"minority vote: {c} {pair_votes[(c, ref)]}/{runs}" for c in cand_by_name if pair_votes[(c, ref)]]
            undecided = [c for c in cand_by_name if unclear[(c, ref)]]
            rows.append(row(ref, "", "Reference set only", "", f"{runs - ref_hit_runs[ref]}/{runs}",
                            minority + [f"unclear: {c} {unclear[(c, ref)]}/{runs}" for c in undecided],
                            pair_reason[(undecided[0], ref)] if undecided else ""))

    method_only = [c for c in cand_by_name if not any((c, ref) in accepted for ref in ref_names)]
    for cand in method_only:
        minority = [f"minority vote: {ref} {pair_votes[(cand, ref)]}/{runs}" for ref in ref_names if pair_votes[(cand, ref)]]
        undecided = [f"unclear for {ref} {unclear[(cand, ref)]}/{runs}" for ref in ref_names if unclear[(cand, ref)]]
        rows.append(row("", cand, "Method generated only", "", f"{no_match_votes[cand]}/{runs}",
                        minority + undecided + missing_reason(cand) + unresolved_reason(cand),
                        no_match_reason.get(cand, "")))

    matched_refs = [ref for ref in ref_names if any((c, ref) in accepted for c in cand_by_name)]
    harmonised_total = len(matched_refs) + len(method_only)
    metrics = {
        "matched": len(matched_refs),
        "reference_total": len(ref_names),
        "method_total": len(candidates),
        "method_harmonised_total": harmonised_total,
        "recall": round(len(matched_refs) / len(ref_names), 3) if ref_names else None,
        "precision": round(len(matched_refs) / harmonised_total, 3) if harmonised_total else None,
        "matched_reference_variables": matched_refs,
        "reference_only": [ref for ref in ref_names if ref not in matched_refs],
        "method_only": method_only,
        "rows_for_review": sum(r["review"] == "yes" for r in rows),
        "pair_votes": [{"method_variable": c, "reference_variable": ref, "votes": n, "rules": dict(rule_votes[(c, ref)])}
                       for (c, ref), n in sorted(pair_votes.items())],
        "unclear_pairs": [{"method_variable": c, "reference_variable": ref, "runs": n}
                          for (c, ref), n in sorted(unclear.items())],
    }
    return rows, metrics


def main():
    parser = argparse.ArgumentParser(description="Harmonise a run's final adjustment set with a reference dictionary.")
    parser.add_argument("--reference", required=True, help="reference variable dictionary (JSON)")
    parser.add_argument("--run", required=True, help="run folder or its *_adjustment_final.json")
    parser.add_argument("--runs", type=int, default=5, help="independent judge runs (default 5)")
    parser.add_argument("--threshold", type=int, default=3, help="votes needed to accept a pair (default 3)")
    parser.add_argument("--provider", choices=sorted(PROVIDERS), default=default_provider(),
                        help="default: LLM_PROVIDER, else openrouter")
    parser.add_argument("--model", help="judge model (default: gpt-5.4 on the chosen provider)")
    parser.add_argument("--out-dir", help="output folder (default: the folder of the final adjustment set)")
    args = parser.parse_args()

    load_dotenv()
    base_url, key_env, default_model = PROVIDERS[args.provider]
    model = args.model or default_model
    client = OpenAI(base_url=base_url, api_key=os.getenv(key_env), max_retries=8)

    reference = load_reference(args.reference)
    final_json = find_final_set(args.run)
    candidates = load_candidates(final_json)
    out_dir = args.out_dir or os.path.dirname(final_json)
    os.makedirs(out_dir, exist_ok=True)
    print(f"Reference: {args.reference} ({len(reference['variables'])} variables)")
    print(f"Method set: {final_json} ({len(candidates)} variables)")
    print(f"Judge    : {model} via {args.provider}, {args.runs} runs, accept at >= {args.threshold}/{args.runs}")

    with ThreadPoolExecutor(max_workers=args.runs) as pool:
        judgements = list(pool.map(lambda seed: judge_once(client, model, reference, candidates, seed),
                                   range(1, args.runs + 1)))
    rows, metrics = harmonise(judgements, reference, candidates, args.threshold)

    table_path = os.path.join(out_dir, "harmonisation_table.csv")
    with open(table_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=TABLE_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    metrics_path = os.path.join(out_dir, "harmonisation_metrics.json")
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump({
            "reference": os.path.relpath(args.reference),
            "final_adjustment_set": os.path.relpath(final_json),
            "created": datetime.now().isoformat(timespec="seconds"),
            "judge": {"provider": args.provider, "model": model, "runs": args.runs, "threshold": args.threshold},
            **metrics,
            "judgements": judgements,
        }, f, indent=2, ensure_ascii=False)

    print(f"\nMatched          : {metrics['matched']}/{metrics['reference_total']} reference variables "
          f"(recall {metrics['recall']}, precision {metrics['precision']} over "
          f"{metrics['method_harmonised_total']} harmonised method variables)")
    print(f"Reference only   : {metrics['reference_only']}")
    print(f"Method only      : {metrics['method_only']}")
    print(f"Rows for review  : {metrics['rows_for_review']}")
    print(f"\nTable  : {table_path}\nMetrics: {metrics_path}")


if __name__ == "__main__":
    main()
