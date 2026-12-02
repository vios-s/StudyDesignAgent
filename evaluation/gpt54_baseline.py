"""
evaluation/gpt54_baseline.py

GPT-5.4 baseline: the research question and the name of the target dataset go straight to GPT-5.4, as a
clinical researcher would ask it for an adjustment set, and it answers in one response, in SDA's order:
(1) the minimal sufficient adjustment set, decided before considering what the dataset records; (2) the
selection variables; (3) the availability of each variable in the dataset, judged from its own knowledge,
with unavailable adjustment variables replaced by available ones that block the same backdoor paths, or
reported as unmeasured confounders. It gets the same inputs as SDA and the same selection rule, but is not
asked for a causal diagram and gets none of SDA's methodological rules, no literature, no field-level
metadata and no tools.

Each run writes its variables in the format of SDA's final adjustment set, so
evaluate_harmonisation.py scores both the same way; the step-1 set (before availability) is written
in the same format, to compare with SDA's Step 8 set. The dataset fields GPT-5.4 names for each
variable are then looked up in the metadata DB, which the model never sees; the share of names that
do not exist shows what SDA's metadata matching adds. The lookup checks only that a field of that
name exists, not that it measures the variable.

Outputs:
  <out-dir>/run_<n>/gpt54_baseline_adjustment_final.json  the final variable set (after step 3): variable,
        design_roles, knowledge_card (the model's definition), children (its components), availability,
        dataset_fields with the field check, replaces, rationale
  <out-dir>/run_<n>/gpt54_baseline_causal_set.json  selection variables and the step-1 adjustment set,
        before availability (evaluate with: evaluate_harmonisation.py --run <this file> --out-dir ...)
  <out-dir>/run_<n>/gpt54_baseline_run.json  prompts and their hashes, request settings, response
        model, token usage and the raw output, including the unmeasured confounders
  <out-dir>/gpt54_baseline_summary.json      variable counts and field check per run

Usage (from the repo root):
    python evaluation/gpt54_baseline.py \
        --question "Assess the association between breastfeeding duration and cognitive performance among youths in China." \
        --dataset "China Family Panel Studies (CFPS)" \
        --metadata-db metadata_database/cfps_db/cfps_metadata.db \
        --out-dir test_results/case2/gpt54_baseline
    python evaluation/evaluate_harmonisation.py --reference evaluation/reference_dictionaries/case2.json \
        --run test_results/case2/gpt54_baseline/run_1
"""

import argparse
import hashlib
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Literal

from dotenv import load_dotenv
from openai import OpenAI
from pydantic import BaseModel, Field

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # repo root
from evaluate_harmonisation import PROVIDERS, default_provider

FINAL_SET_FILE = "gpt54_baseline_adjustment_final.json"
CAUSAL_SET_FILE = "gpt54_baseline_causal_set.json"
RUN_RECORD_FILE = "gpt54_baseline_run.json"

# The task follows SDA's order, asked as a researcher would ask it: no causal diagram and none of SDA's
# methodological rules (prompts/dag_process.py); only the selection rule (prompts/adjustment_process.py) is shared,
# as it defines which variables count as selection variables.
SYSTEM_PROMPT = """You are an expert in causal inference and observational study design.

For the research question and target dataset in the user message, specify the variables to obtain from the dataset, other than the exposure and the outcome, in three steps.

Step 1. Adjustment set. Give a minimal sufficient adjustment set for estimating the effect of the exposure on the outcome: pre-exposure variables that block every backdoor path between the exposure and the outcome, and from which no variable can be removed without leaving such a path open. Decide it before considering what the dataset records.

Step 2. Selection variables: one variable for each characteristic that defines the population named in the research question, and nothing else. Other inclusion or exclusion criteria, places and calendar periods are not selection variables, and requiring the exposure or the outcome to be recorded does not make them, or indicators of their recording, selection variables. A variable can be both a selection variable and a confounder.

Step 3. Availability. Field-level metadata are not provided: judge from your knowledge of the dataset whether each variable of steps 1 and 2 is available (recorded in the dataset), derivable (computed from what it records) or unavailable. Replace each unavailable adjustment variable with available or derivable variables that block the same backdoor paths, so that the set still blocks every backdoor path. If no replacement exists, report the variable as an unmeasured confounder. The final variables are the available and derivable selection and adjustment variables.

Each entry is one measurable variable: list needed variables separately and choose one measure where there are alternatives, rather than joining them with "or", "and" or "/". A composite (an index, a score or a group of conditions) is one entry only if it enters the analysis as a single variable.

Use only your own knowledge and the user message. Do not use tools or retrieve information."""

VARIABLE_NAME = "One measurable variable, not several variables or alternative measures joined by 'or', 'and' or '/'"
DEFINITION = ("What is measured, for whom (whose characteristic, when the study involves more than one person), "
              "and when relative to the exposure")
COMPONENTS = "Variables a composite is made of; empty for a single variable"


class StepVariable(BaseModel):
    name: str = Field(description=VARIABLE_NAME)
    definition: str = Field(description=DEFINITION)
    components: list[str] = Field(description=COMPONENTS)


class BaselineVariable(BaseModel):
    name: str = Field(description=VARIABLE_NAME)
    roles: list[Literal["selection", "confounder"]] = Field(min_length=1)
    definition: str = Field(description=DEFINITION)
    components: list[str] = Field(description=COMPONENTS)
    availability: Literal["available", "derivable"] = Field(
        description="available: recorded in the dataset; derivable: computed from what the dataset records")
    dataset_fields: list[str] = Field(description="Dataset fields that hold or derive the variable, as named in the "
                                                  "dataset; empty if you do not know their names")
    replaces: list[str] = Field(description="The unavailable step-1 adjustment variables this variable replaces; "
                                            "empty if it is itself a step-1 or step-2 variable")
    rationale: str


class UnmeasuredConfounder(BaseModel):
    name: str
    definition: str
    rationale: str


class BaselineOutput(BaseModel):
    adjustment_set: list[StepVariable] = Field(
        description="Step 1: the minimal sufficient adjustment set, before considering availability")
    selection_variables: list[StepVariable] = Field(description="Step 2: the selection variables")
    variables: list[BaselineVariable] = Field(
        description="Step 3: the final selection and adjustment variables, all available or derivable")
    unmeasured_confounders: list[UnmeasuredConfounder] = Field(
        description="Step 3: unavailable adjustment variables that no available or derivable variables can replace")


def build_user_prompt(question: str, dataset: str) -> str:
    return f"<research_question>\n{question}\n</research_question>\n\n<target_dataset>\n{dataset}\n</target_dataset>"


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def load_field_names(db_path: str) -> set:
    """Every column name in the metadata DB (lower case), read with metadata_match's catalogue loader."""
    from metadata_match import _column_key, load_catalogue
    names = set()
    for column in load_catalogue(db_path).columns:
        name = _column_key(column["row_data"])[2]
        if name:
            names.add(str(name).strip().casefold())
    return names


def check_field(field: str, names: set) -> str:
    """"exists" if the field name, or its last part after a table prefix ("TABLE.COLUMN"), is a column name."""
    field = re.sub(r"\(.*?\)", "", field).strip()
    parts = [p.strip() for p in re.split(r"[.:/]", field) if p.strip()]
    candidates = {field.casefold()} | ({parts[-1].casefold()} if parts else set())
    return "exists" if candidates & names else "not_found"


def run_once(client: OpenAI, settings: dict, user_prompt: str, run_dir: str, field_names: set | None,
             output_model: type[BaselineOutput] = BaselineOutput, record_extra: dict | None = None) -> None:
    """One independent request; writes the run record and, if it succeeds, the variable set. Variants of the
    baseline (ablation_literature_retrieval.py) pass a subclass of BaselineOutput and their own record fields."""
    os.makedirs(run_dir, exist_ok=True)
    record = {
        "started": datetime.now().isoformat(timespec="seconds"),
        **(record_extra or {}),
        "request": {**settings, "tools": "none registered"},
        "system_prompt_sha256": sha256(SYSTEM_PROMPT),
        "user_prompt_sha256": sha256(user_prompt),
        "system_prompt": SYSTEM_PROMPT,
        "user_prompt": user_prompt,
    }
    try:
        response = client.chat.completions.parse(
            model=settings["model"],
            messages=[{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user_prompt}],
            response_format=output_model,
            temperature=settings["temperature"],
        )
        message = response.choices[0].message
        if message.tool_calls:
            raise RuntimeError("unexpected tool calls: " + ", ".join(tc.function.name for tc in message.tool_calls))
        if message.refusal or message.parsed is None:
            raise RuntimeError(f"no parsed output (refusal: {message.refusal!r}); raw: {message.content!r}")
    except Exception as exc:
        record.update({"status": "error", "error": f"{type(exc).__name__}: {exc}"})
        with open(os.path.join(run_dir, RUN_RECORD_FILE), "w", encoding="utf-8") as f:
            json.dump(record, f, indent=2, ensure_ascii=False)
        print(f"  {run_dir}: ERROR {record['error']}")
        return

    output = message.parsed
    record.update({
        "status": "success",
        "completed": datetime.now().isoformat(timespec="seconds"),
        "response_model": response.model,
        "finish_reason": response.choices[0].finish_reason,
        "usage": response.usage.model_dump(mode="json") if response.usage else None,
        "output": output.model_dump(mode="json"),
    })
    with open(os.path.join(run_dir, RUN_RECORD_FILE), "w", encoding="utf-8") as f:
        json.dump(record, f, indent=2, ensure_ascii=False)
    write_sets(output, run_dir, field_names)


def write_sets(output: BaselineOutput, run_dir: str, field_names: set | None) -> None:
    """The final set and the step-1 set in the format of SDA's *_adjustment_final.json, with any fields a subclass
    of the output models adds."""
    final = [{
        "variable": v.name,
        "design_roles": list(dict.fromkeys(v.roles)),
        "knowledge_card": v.definition,
        "children": v.components,
        "availability": v.availability,
        "dataset_fields": [{"field": f, "check": check_field(f, field_names)} if field_names is not None else {"field": f}
                           for f in v.dataset_fields],
        "replaces": v.replaces,
        "rationale": v.rationale,
        **v.model_dump(exclude=set(BaselineVariable.model_fields)),
    } for v in output.variables]
    # Step-1 set: the selection variables and the adjustment set before availability (a variable in both has both roles)
    causal = {}
    for role, entries in (("selection", output.selection_variables), ("confounder", output.adjustment_set)):
        for v in entries:
            node = causal.setdefault(v.name, {"variable": v.name, "design_roles": [], "knowledge_card": v.definition,
                                              "children": v.components,
                                              **v.model_dump(exclude=set(StepVariable.model_fields))})
            node["design_roles"].append(role)
    for name, data in ((FINAL_SET_FILE, final), (CAUSAL_SET_FILE, list(causal.values()))):
        with open(os.path.join(run_dir, name), "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)


def summarise_run(run_dir: str) -> dict:
    """Variable counts and field check of one run, read from its files."""
    with open(os.path.join(run_dir, RUN_RECORD_FILE), encoding="utf-8") as f:
        record = json.load(f)
    if record.get("status") != "success":
        return {"run_dir": run_dir, "status": "error", "error": record.get("error")}
    with open(os.path.join(run_dir, FINAL_SET_FILE), encoding="utf-8") as f:
        nodes = json.load(f)
    checks = [d["check"] for n in nodes for d in n["dataset_fields"] if "check" in d]
    return {
        "run_dir": run_dir,
        "status": "success",
        "response_model": record.get("response_model"),
        "step1_adjustment_set": len(record["output"]["adjustment_set"]),
        "variables": len(nodes),
        "selection": sum("selection" in n["design_roles"] for n in nodes),
        "confounder": sum("confounder" in n["design_roles"] for n in nodes),
        "replacements": sum(bool(n["replaces"]) for n in nodes),
        "unmeasured_confounders": [u["name"] for u in record["output"]["unmeasured_confounders"]],
        "variables_without_named_field": sum(not n["dataset_fields"] for n in nodes),
        "fields_named": len(checks),
        "fields_existing": checks.count("exists"),
        "variables_with_an_existing_field": sum(any(d.get("check") == "exists" for d in n["dataset_fields"])
                                                for n in nodes) if checks else None,
    }


def main():
    parser = argparse.ArgumentParser(description="GPT-5.4 baseline: research question + dataset name -> adjustment set.")
    parser.add_argument("--question", required=True, help="research question, exactly as given to SDA")
    parser.add_argument("--dataset", required=True, help="target dataset name, as given to SDA")
    parser.add_argument("--metadata-db", help="metadata DB for the field check (never sent to the model)")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--runs", type=int, default=5, help="independent runs (default 5)")
    parser.add_argument("--temperature", type=float, default=0.2, help="default 0.2, as for SDA's GPT-5.4 agents")
    parser.add_argument("--provider", choices=sorted(PROVIDERS), default=default_provider(),
                        help="default: LLM_PROVIDER, else openrouter")
    parser.add_argument("--model", help="default: gpt-5.4 on the chosen provider")
    parser.add_argument("--overwrite", action="store_true", help="rerun runs that already succeeded")
    args = parser.parse_args()

    load_dotenv()
    base_url, key_env, default_model = PROVIDERS[args.provider]
    settings = {"provider": args.provider, "base_url": base_url, "model": args.model or default_model,
                "temperature": args.temperature}
    client = OpenAI(base_url=base_url, api_key=os.getenv(key_env), max_retries=8, timeout=900)
    user_prompt = build_user_prompt(args.question, args.dataset)
    field_names = load_field_names(args.metadata_db) if args.metadata_db else None
    print(f"GPT-5.4 baseline: {settings['model']} via {args.provider}, {args.runs} runs, temperature {args.temperature}")
    if field_names is not None:
        print(f"Field check against {args.metadata_db} ({len(field_names):,} column names)")

    def run(n: int) -> str:
        run_dir = os.path.join(args.out_dir, f"run_{n}")
        record_path = os.path.join(run_dir, RUN_RECORD_FILE)
        if not args.overwrite and os.path.exists(record_path):
            with open(record_path, encoding="utf-8") as f:
                if json.load(f).get("status") == "success":
                    print(f"  {run_dir}: kept (use --overwrite to rerun)")
                    return run_dir
        run_once(client, settings, user_prompt, run_dir, field_names)
        return run_dir

    with ThreadPoolExecutor(max_workers=args.runs) as pool:
        runs = [summarise_run(run_dir) for run_dir in pool.map(run, range(1, args.runs + 1))]
    for r in runs:
        if r["status"] == "success":
            print(f"  {r['run_dir']}: step 1 {r['step1_adjustment_set']} adjustment variables; "
                  f"final {r['variables']} variables ({r['selection']} selection, "
                  f"{r['confounder']} confounder, {r['replacements']} replacements, "
                  f"{len(r['unmeasured_confounders'])} unmeasured); {r['variables_without_named_field']} without a named field; "
                  f"{r['fields_existing']}/{r['fields_named']} named fields exist in the metadata DB")

    summary = {
        "created": datetime.now().isoformat(timespec="seconds"),
        "question": args.question,
        "dataset": args.dataset,
        "metadata_db": os.path.relpath(args.metadata_db) if args.metadata_db else None,
        "settings": settings,
        "runs": runs,
    }
    with open(os.path.join(args.out_dir, "gpt54_baseline_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)
    failed = [r["run_dir"] for r in runs if r["status"] == "error"]
    print(f"\nSummary: {os.path.join(args.out_dir, 'gpt54_baseline_summary.json')}"
          + (f"\nFailed runs (rerun the same command to retry them): {failed}" if failed else ""))


if __name__ == "__main__":
    main()
