"""
ablation_no_dag.py

"No DAG" ablation: the literature variables go straight to metadata matching.

Reads one full-pipeline run directory and reuses its DAG nodes, i.e. the same candidate
variables the DAG step received. Instead of building a DAG and selecting a backdoor
adjustment set, every candidate covariate is matched against the metadata DB and every
variable that is found becomes an adjustment variable. Nothing upstream is rerun, so each
no-DAG run is paired with the full run it was derived from and differs only in the DAG step.

Candidates: top-level DAG nodes with the role "covariate", except the treatment and outcome
nodes. Eligibility variables are copied unchanged from the paired full run (with their match
status there), so the comparison isolates the adjustment set. Candidates the full run already
matched keep its match result; only the others are matched, so run-to-run variation of metadata
matching does not leak into the comparison.

Usage:
    python ablation_no_dag.py --full test_results/case2/full/run1
        (writes to test_results/case2/no_dag/run1)
    python ablation_no_dag.py --full <full run dir> --out <no_dag run dir> --db <metadata DB> [--slug <E>_<O>]
"""

import argparse
import ast
import asyncio
import csv
import glob
import json
import os
import re
from datetime import datetime

from adj_tools import build_metadata_match_nodes, save_metadata_match_nodes
from metadata_match import (MATCH_CSV_FIELDNAMES, drop_column_duplicates, match_variables, print_match_summary,
                            selected_columns, write_match_csv)
from utils import start_run_log


def find_dag_nodes_file(full_dir: str, slug: str | None = None) -> str:
    """The DAG nodes JSON of a full run (extracted_variables_<E>_<O>_dag.json); slug is <E>_<O>, needed when the
    folder holds more than one."""
    pattern = f"extracted_variables_{slug or '*'}_dag.json"
    files = sorted(glob.glob(os.path.join(full_dir, pattern)))
    if len(files) != 1:
        raise FileNotFoundError(f"Expected one {pattern} in {full_dir}, found {files}; pass --slug")
    return files[0]


def latest_run_log(full_dir: str) -> str | None:
    logs = sorted(glob.glob(os.path.join(full_dir, "run_*.log")))
    return logs[-1] if logs else None


def db_from_run_log(log_path: str | None) -> str | None:
    """The metadata DB the full run used, from the settings block at the top of its run log."""
    if not log_path:
        return None
    with open(log_path, encoding="utf-8", errors="replace") as f:
        for line in f:
            m = re.match(r"metadata_db\s*:\s*(.+)$", line.strip())
            if m and m.group(1) != "None":
                return m.group(1)
    return None


def timing_from_run_log(log_path: str | None) -> dict:
    """{variable: timing label} from the full run's timing classification, if its log has it."""
    if not log_path:
        return {}
    timing, in_block = {}, False
    with open(log_path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if "Timing classified for" in line:
                timing, in_block = {}, True  # keep the last classification in the log
                continue
            m = re.match(r"\s+(\w+): (\[.*\])\s*$", line) if in_block else None
            if not m:
                in_block = False
                continue
            for variable in ast.literal_eval(m.group(2)):
                timing[variable] = m.group(1)
    return timing


def timing_of_full_run(full_dir: str) -> dict:
    """Timing labels from the newest run log that has a timing classification; a rerun of later steps has none."""
    for log_path in sorted(glob.glob(os.path.join(full_dir, "run_*.log")), reverse=True):
        timing = timing_from_run_log(log_path)
        if timing:
            return timing
    return {}


def study_population(full_dir: str) -> str:
    """The PECO population of the full run, from its full-text screening details (empty if absent)."""
    for path in glob.glob(os.path.join(full_dir, "fulltext_screen_*_details.json")):
        with open(path, encoding="utf-8") as f:
            return str(json.load(f).get("peco", {}).get("population", ""))
    return ""


def default_out_dir(full_dir: str) -> str:
    """Replace the path component "full" with "no_dag" (test_results/caseX/full/run1 → .../no_dag/run1)."""
    parts = os.path.normpath(full_dir).split(os.sep)
    if "full" not in parts:
        raise ValueError(f"No 'full' component in {full_dir}; pass --out explicitly")
    parts[len(parts) - 1 - parts[::-1].index("full")] = "no_dag"
    return os.sep.join(parts)


async def run_no_dag(full_dir: str, out_dir: str, db_path: str | None, slug: str | None = None) -> dict:
    dag_nodes_json = find_dag_nodes_file(full_dir, slug)
    base = os.path.basename(dag_nodes_json)[: -len(".json")]
    full_log = latest_run_log(full_dir)
    db_path = db_path or db_from_run_log(full_log)
    if not db_path:
        raise ValueError("No metadata DB given and none found in the full run's log; pass --db")

    start_run_log(out_dir, settings={
        "ablation": "no_dag",
        "full_run": os.path.relpath(full_dir),
        "metadata_db": db_path,
    })

    with open(dag_nodes_json, encoding="utf-8") as f:
        dag_nodes = json.load(f)
    with open(os.path.join(full_dir, f"{base}_adjustment_summary.json"), encoding="utf-8") as f:
        full_summary = json.load(f)

    anchor_roles = {"treatment", "outcome"}
    candidates = [
        n["variable"] for n in dag_nodes
        if "covariate" in (n.get("roles") or []) and not anchor_roles & set(n.get("roles") or [])
    ]
    eligibility = list(full_summary.get("eligibility_variables", []))
    candidates = [v for v in candidates if v not in eligibility]
    print(f"\nCandidates from the full run's DAG nodes: {len(candidates)} covariate(s)")
    print(f"Eligibility variables copied from the full run: {eligibility}")

    # Every candidate found in the metadata DB is adjusted for; there is no DAG to replace one that is not.
    # Results the full run already has are reused, so the pair differs only in the DAG step.
    full_status = full_summary.get("match_status", {})
    reused = {v: full_status[v] for v in candidates if v in full_status}
    to_match = [v for v in candidates if v not in reused]
    print(f"Match results reused from the full run: {len(reused)}; matched now: {len(to_match)}")
    results = await match_variables(build_metadata_match_nodes(to_match, [], dag_nodes), db_path,
                                    study_subject=study_population(full_dir)) if to_match else []
    status = {**reused, **{r["variable"]: r["status"] for r in results}}
    found = [v for v in candidates if status.get(v, "not_found") != "not_found"]
    not_found = [v for v in candidates if v not in found]

    # Matched columns: the full run's for reused and eligibility variables, the new results' for the rest
    columns = dict(full_summary.get("metadata_columns", {}))
    columns.update({r["variable"]: selected_columns(r) for r in results})
    # Anchor keywords, from the full run's match table for reused variables, show which columns name a variable
    full_csv = os.path.join(full_dir, f"{base}_metadata_match_results.csv")
    anchors = {}
    if os.path.exists(full_csv):
        with open(full_csv, newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                anchors.setdefault(row["variable"], [a for a in (row.get("anchor_keywords") or "").split("; ") if a])
    anchors.update({r["variable"]: r["plan"].get("anchor_keywords", []) for r in results})
    # As in the full pipeline, a variable whose columns another one already uses adds nothing
    adjustment, column_duplicates = drop_column_duplicates(found, columns, status, anchors)

    # Selection variables the full run added for population concepts are not DAG nodes; take them
    # (with their knowledge cards) from its final set
    with open(os.path.join(full_dir, f"{base}_adjustment_final.json"), encoding="utf-8") as f:
        dag_names = {n["variable"] for n in dag_nodes}
        selection_nodes = [n for n in json.load(f) if n["variable"] in eligibility and n["variable"] not in dag_names]
    final_nodes = build_metadata_match_nodes(adjustment, eligibility, dag_nodes + selection_nodes)
    for node in final_nodes:
        node["metadata_match_status"] = status.get(node["variable"]) or full_status.get(node["variable"], "not_found")
        node["metadata_columns"] = columns.get(node["variable"], [])
    save_metadata_match_nodes(final_nodes, os.path.join(out_dir, f"{base}_adjustment_final.json"))

    # Match table: rows matched now, plus the full run's rows for reused and eligibility variables
    match_csv = os.path.join(out_dir, f"{base}_metadata_match_results.csv")
    write_match_csv(results, match_csv)
    if os.path.exists(full_csv):
        keep = set(reused) | set(eligibility)
        with open(full_csv, newline="", encoding="utf-8") as f:
            full_rows = [row for row in csv.DictReader(f) if row.get("variable") in keep]
        with open(match_csv, "a", newline="", encoding="utf-8") as f:
            csv.DictWriter(f, fieldnames=MATCH_CSV_FIELDNAMES, extrasaction="ignore").writerows(full_rows)
    if results:
        print_match_summary(results)

    # Timing labels of the full run show how many adjusted variables are post-treatment (bad controls)
    timing = timing_of_full_run(full_dir)
    summary = {
        "ablation": "no_dag",
        "full_run": os.path.relpath(full_dir),
        "created": datetime.now().isoformat(timespec="seconds"),
        "metadata_db": db_path,
        "candidates": candidates,
        "adjustment_set": adjustment,
        "eligibility_variables": eligibility,
        "not_found": not_found,
        "column_duplicates": column_duplicates,
        "match_status": {**{v: full_status.get(v, "not_found") for v in eligibility}, **status},
        "metadata_columns": {v: columns.get(v, []) for v in adjustment + eligibility},
        "timing_from_full_run": {v: timing.get(v, "unknown") for v in adjustment} if timing else None,
    }
    with open(os.path.join(out_dir, f"{base}_adjustment_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)

    print(f"\nNO-DAG ADJUSTMENT SET ({len(adjustment)}): {adjustment}")
    print(f"Not found in the metadata DB ({len(not_found)}): {not_found}")
    if timing:
        post = [v for v in adjustment if timing.get(v) == "post"]
        print(f"Post-treatment variables in the set (full run timing): {post}")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="No-DAG ablation from one full-pipeline run directory.")
    parser.add_argument("--full", required=True, help="Full-pipeline run directory to read.")
    parser.add_argument("--out", default="", help="Output directory (default: 'full' replaced by 'no_dag' in --full).")
    parser.add_argument("--db", default="", help="Metadata DB (default: the one recorded in the full run's log).")
    parser.add_argument("--slug", help="<exposure>_<outcome> of the extracted_variables_*_dag.json to read, when the "
                                       "run folder holds more than one")
    args = parser.parse_args()

    out_dir = args.out or default_out_dir(args.full)
    asyncio.run(run_no_dag(args.full, out_dir, args.db or None, args.slug))


if __name__ == "__main__":
    main()
