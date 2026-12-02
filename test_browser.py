"""
Variable Extraction from Research Papers using Parallel Workers
Uses direct asyncio pattern for true parallel execution
Includes full-text screening with dual reviewers before variable extraction
"""

import os
import asyncio
import multiprocessing as mp
import time
import pandas as pd
import json
import textwrap
import re
from camel.agents import ChatAgent
from camel.messages import BaseMessage
from camel.types import ModelPlatformType
from dotenv import load_dotenv
import pubmed_tools
from pubmed_tools import get_fulltext, extract_fulltext_content, strip_references
from typing import List, Dict, Any
from utils import *

import logging
logging.getLogger('camel').setLevel(logging.WARNING)
logging.getLogger('httpx').setLevel(logging.WARNING)

from prompts.variable_process import _variable_extraction_task_prompt, _normalize_and_temporal_prompt, _deduplicate_variable_prompt, _build_dag_stage1_prompt, _build_dag_level1_prompt, _build_dag_level2_prompt, _level2_synthesis_check_prompt, _transportability_check_prompt, _node_labeling_prompt
from literature_screen import DualReviewerScreener
from prompts.fulltext_screening_process import (
    _fulltext_criteria_generation_prompt,
    _fulltext_reviewer_task_prompt,
    _fulltext_reviewer_system_prompt,
)

load_dotenv()
extraction_model = create_model("openai/gpt-5.4", {"temperature": 0.2, "max_tokens": 100000})
reviewer_model = create_model("openai/gpt-5.4-nano", {"temperature": 0.2, "max_tokens": 100000})

# Model for deduplication
dedup_model = create_model("openai/gpt-5.4", {"temperature": 0.2, "max_tokens": 200000},
                           model_platform=ModelPlatformType.ANTHROPIC)

# Papers processed concurrently in full-text screening (one process each, two reviewers per paper)
# and in variable extraction. Their calls carry whole papers, so both stay low to respect API rate limits.
FULLTEXT_SCREEN_PROCESSES = 3
EXTRACTION_WORKERS = 3
# Attempts per paper in variable extraction: a timeout, an error or an empty extraction is retried,
# and a paper that still fails is reported rather than skipped silently
EXTRACTION_ATTEMPTS = 3


class FullTextScreener(DualReviewerScreener):
    """
    Full-text screening with dual reviewers.
    Generates more specific criteria than abstract screening since
    we have the complete paper. Applies specificity over sensitivity.
    """

    def _criteria_generation_prompt(self, num_criteria: int = 6) -> str:
        return _fulltext_criteria_generation_prompt(
            self.population, self.exposure, self.comparison, self.outcome, num_criteria
        )

    def _create_reviewer_agent(
        self, role_name: str, persona: str, criteria_text: str, n_criteria: int
    ) -> ChatAgent:
        """Create a full-text reviewer agent using Claude Sonnet for longer content."""
        task = _fulltext_reviewer_task_prompt(
            self.population, self.exposure, self.comparison, self.outcome, criteria_text, n_criteria
        )

        sys_msg = BaseMessage.make_assistant_message(
            role_name=role_name,
            content=_fulltext_reviewer_system_prompt(role_name, persona, task),
        )


        return ChatAgent(system_message=sys_msg, model=reviewer_model, token_limit=128000, step_timeout=600)


# ─────────────────────────────────────────────────────────────────────────────
# PART 1 — Full-text screening
# ─────────────────────────────────────────────────────────────────────────────

async def screen_single_paper(
    worker_id: int,
    pmid: str,
    doi: str,
    screener: FullTextScreener,
    personas: List[Dict],
    criteria_text: str,
    n_criteria: int,
    resource_folder: str = None,
) -> Dict[str, Any]:
    """
    Fetch full text for one paper, parse into four sections, and run
    dual-reviewer screening on the structured content.

    Returns a dict with:
      - id, fulltext_decision, per-reviewer details
      - methods, results, discussion, tables  ← ready for variable extraction
    'fulltext_decision' is 'NO_FULLTEXT' when the paper cannot be retrieved, and 'ERROR'
    when a review failed and no reviewer voted INCLUDE.
    """
    base = {
        "id": pmid,
        "fulltext_decision": "NO_FULLTEXT",
        "fulltext_reviewer_1_decision": "",
        "fulltext_reviewer_1_rationale": "",
        "fulltext_reviewer_2_decision": "",
        "fulltext_reviewer_2_rationale": "",
        "fulltext_agreement": "",
        "fulltext": "",
    }

    content = await asyncio.to_thread(get_fulltext, pmid, doi or None, resource_folder)
    if not content:
        print(f"  [Worker {worker_id}] Paper {pmid}: full text unavailable")
        return base

    # BioC XML is reduced to its passage/table text; Markdown is returned as-is
    screen_content = extract_fulltext_content(content)

    # Dual-reviewer screening — fresh agents per paper for async safety
    screening_agents = [
        screener._create_reviewer_agent(
            p["role_name"], p["persona"], criteria_text, n_criteria
        )
        for p in personas
    ]
    screen_result = await screener._screen_paper_dual(
        agents=screening_agents,
        paper_id=pmid,
        paper_content=screen_content,
        n_criteria=n_criteria,
    )

    r1    = screen_result["reviewer_1"]
    r2    = screen_result["reviewer_2"]
    decisions = {r1["decision"], r2["decision"]}
    agree = screen_result["agreement"] and "ERROR" not in decisions

    # Decision rule: at least one reviewer votes INCLUDE → INCLUDE; a failed review is an ERROR, not an exclusion
    if "INCLUDE" in decisions:
        final = "INCLUDE"
    elif "ERROR" in decisions:
        final = "ERROR"
    else:
        final = "EXCLUDE"

    # Population match: when reviewers disagree, keep the more conservative label
    match_rank = {"exact": 2, "partial": 1, "mismatch": 0}
    matches = [m for m in (r1.get("population_match"), r2.get("population_match")) if m in match_rank]
    population_match = min(matches, key=match_rank.get) if matches else ""

    agreement_tag = "AGREE" if agree else "REVIEW FAILED" if "ERROR" in decisions else "DISAGREE"
    print(
        f"  [Worker {worker_id}] Paper {pmid}: "
        f"R1={r1['decision']} R2={r2['decision']} "
        f"[{agreement_tag}] → {final}"
    )

    return {
        "id": pmid,
        "fulltext_decision": final,
        "fulltext_reviewer_1_decision": r1["decision"],
        "fulltext_reviewer_1_rationale": r1["rationale"],
        "fulltext_reviewer_2_decision": r2["decision"],
        "fulltext_reviewer_2_rationale": r2["rationale"],
        "fulltext_agreement": agree,
        "population_match": population_match,
        "fulltext": content,
    }


def _base_screen_result(pmid: str, decision: str = "NO_FULLTEXT", error: str = "") -> Dict[str, Any]:
    return {
        "id": pmid,
        "fulltext_decision": decision,
        "fulltext_reviewer_1_decision": "",
        "fulltext_reviewer_1_rationale": "",
        "fulltext_reviewer_2_decision": "",
        "fulltext_reviewer_2_rationale": "",
        "fulltext_agreement": "",
        "population_match": "",
        "fulltext": "",
        "error": error,
    }


def _screen_paper_process_target(payload: Dict[str, Any], result_queue) -> None:
    """
    Entry point for a per-paper subprocess (spawned fresh, not a pooled worker).

    Rebuilds the screener from plain picklable PECO strings rather than
    receiving the parent's screener/model objects, since those hold live
    HTTP client state that isn't safe to pickle across a process boundary.
    Running each paper in its own process (instead of asyncio.to_thread)
    means a stuck network/LLM call can be force-killed by the parent via
    process.terminate() — a hung *thread* can't be cancelled once a blocking
    socket read is in flight, which is why the old asyncio version could
    stall forever on a single bad paper.
    """
    load_dotenv()
    install_usage_meter()   # this process's LLM usage is sent back with its result
    pmid = payload["pmid"]
    shared_limiter = payload.get("firecrawl_limiter")
    if shared_limiter is not None:
        # A limiter backed by Manager proxies makes Firecrawl's req/min cap hold across all worker processes
        calls, lock, max_calls = shared_limiter
        pubmed_tools._firecrawl_rate_limiter = pubmed_tools._RateLimiter(
            max_calls=max_calls, period=60.0, calls=calls, lock=lock,
        )
    try:
        screener = FullTextScreener(
            exposure=payload["exposure"],
            outcome=payload["outcome"],
            population=payload["population"],
            comparison=payload["comparison"],
            include_threshold=payload["include_threshold"],
        )
        result = asyncio.run(
            screen_single_paper(
                worker_id=payload["worker_id"],
                pmid=pmid,
                doi=payload["doi"],
                screener=screener,
                personas=payload["personas"],
                criteria_text=payload["criteria_text"],
                n_criteria=payload["n_criteria"],
                resource_folder=payload["resource_folder"],
            )
        )
        result_queue.put({**result, "llm_usage": usage_snapshot()})
    except Exception as e:
        result_queue.put({**_base_screen_result(pmid, decision="ERROR", error=str(e)), "llm_usage": usage_snapshot()})


def _run_screening_pool(
    papers: List[tuple],
    screener_config: Dict[str, Any],
    personas: List[Dict],
    criteria_text: str,
    n_criteria: int,
    num_workers: int,
    process_timeout: int,
) -> List[Dict[str, Any]]:
    """
    Synchronous supervisor: keeps up to `num_workers` papers screening
    concurrently, each in its own OS process, and force-kills any paper
    whose process runs past `process_timeout` seconds so one stuck paper
    can no longer stall the whole batch.
    """
    ctx = mp.get_context("spawn")
    results: List[Any] = [None] * len(papers)
    task_iter = iter(enumerate(papers))
    active: Dict[Any, Dict[str, Any]] = {}

    # Firecrawl's per-minute cap is account-wide: a Manager-backed list and lock give every worker one budget
    manager = ctx.Manager()
    firecrawl_limiter = (
        manager.list(),
        manager.Lock(),
        int(os.getenv("FIRECRAWL_MAX_REQ_PER_MIN", "10")),
    )

    def launch_next() -> bool:
        try:
            idx, (pmid, doi) = next(task_iter)
        except StopIteration:
            return False
        q = ctx.Queue()
        payload = {
            "worker_id": idx + 1,
            "pmid": pmid,
            "doi": doi,
            "personas": personas,
            "criteria_text": criteria_text,
            "n_criteria": n_criteria,
            "firecrawl_limiter": firecrawl_limiter,
            **screener_config,
        }
        proc = ctx.Process(target=_screen_paper_process_target, args=(payload, q), daemon=True)
        proc.start()
        active[proc] = {"queue": q, "start": time.monotonic(), "pmid": pmid, "idx": idx}
        return True

    for _ in range(num_workers):
        if not launch_next():
            break

    last_heartbeat = time.monotonic()
    abandoned: set = set()  # processes given up on; never join() these again

    while active:
        for proc in list(active.keys()):
            info = active[proc]

            # Drain the queue on every pass. A paper's full text can exceed the OS pipe buffer, so the child
            # blocks in queue.put() until it is read; checking only after is_alive() turns False would deadlock.
            if "result" not in info:
                try:
                    info["result"] = info["queue"].get_nowait()
                except Exception:
                    pass

            if "result" in info:
                proc.join(5)
                if proc.is_alive():
                    proc.terminate()
                    proc.join(5)
                if isinstance(info["result"], dict):
                    merge_usage(info["result"].pop("llm_usage", None))
                results[info["idx"]] = info["result"]
                try:
                    info["queue"].close()
                except Exception:
                    pass
                del active[proc]
                launch_next()
                continue

            elapsed = time.monotonic() - info["start"]
            timed_out = False
            if proc.is_alive() and elapsed > process_timeout and proc not in abandoned:
                print(f"  [Worker] Paper {info['pmid']}: TIMEOUT after {process_timeout}s — killing process")
                timed_out = True
                proc.terminate()
                proc.join(5)
                if proc.is_alive():
                    proc.kill()
                    proc.join(15)
                if proc.is_alive():
                    # A process stuck in an uninterruptible OS wait (e.g. hung network I/O) can survive SIGKILL:
                    # abandon it and mark the paper as timed out instead of blocking the scheduler.
                    print(f"  [Worker] Paper {info['pmid']}: process would not die (stuck OS-level I/O?) — abandoning it")
                    abandoned.add(proc)

            if not proc.is_alive() or proc in abandoned:
                # No queued result was seen (crashed, killed or produced nothing): one last non-blocking
                # check, then a synthetic result.
                try:
                    result = info["queue"].get_nowait()
                except Exception:
                    result = _base_screen_result(
                        info["pmid"], decision="TIMEOUT" if (timed_out or proc in abandoned) else "ERROR"
                    )
                results[info["idx"]] = result
                try:
                    info["queue"].close()
                except Exception:
                    pass
                abandoned.discard(proc)
                del active[proc]
                launch_next()

        if active and time.monotonic() - last_heartbeat > 20:
            last_heartbeat = time.monotonic()
            status = ", ".join(
                f"{info['pmid']}({time.monotonic() - info['start']:.0f}s)" for info in active.values()
            )
            print(f"  [Scheduler] {len(active)} active: {status}")

        if active:
            time.sleep(0.5)

    manager.shutdown()
    return results


async def screen_papers_parallel(
    paper_list: List[str],
    paper_doi_list: List[str],
    screener: FullTextScreener,
    personas: List[Dict],
    criteria_text: str,
    n_criteria: int,
    num_workers: int = FULLTEXT_SCREEN_PROCESSES,
    process_timeout: int = 240,
    resource_folder: str = None,
) -> List[Dict[str, Any]]:
    """
    Screen papers in parallel, one OS process per paper (bounded to
    num_workers concurrent processes). A paper whose process exceeds
    process_timeout seconds is killed and recorded as TIMEOUT rather than
    hanging the whole run. resource_folder is a folder of local {pmid}.pdf
    files that are used before any remote source.

    Returns one dict per paper with the screening decision and full text.
    """
    print(f"\n{'=' * 60}")
    print(f"FULL-TEXT SCREENING: {len(paper_list)} papers | concurrency={num_workers} | timeout={process_timeout}s")
    print(f"{'=' * 60}")

    papers = list(zip(
        [str(p) for p in paper_list],
        [str(d) if pd.notna(d) else None for d in paper_doi_list],
    ))
    screener_config = {
        "exposure": screener.exposure,
        "outcome": screener.outcome,
        "population": screener.population,
        "comparison": screener.comparison,
        "include_threshold": screener.include_threshold,
        "resource_folder": resource_folder,
    }

    all_results = await asyncio.to_thread(
        _run_screening_pool,
        papers, screener_config, personas, criteria_text, n_criteria, num_workers, process_timeout,
    )

    n_include     = sum(1 for r in all_results if r["fulltext_decision"] == "INCLUDE")
    n_exclude     = sum(1 for r in all_results if r["fulltext_decision"] == "EXCLUDE")
    n_no_fulltext = sum(1 for r in all_results if r["fulltext_decision"] == "NO_FULLTEXT")
    n_error       = sum(1 for r in all_results if r["fulltext_decision"] == "ERROR")
    n_timeout     = sum(1 for r in all_results if r["fulltext_decision"] == "TIMEOUT")
    screened      = n_include + n_exclude
    n_agree       = sum(1 for r in all_results if r.get("fulltext_agreement") is True)

    print(f"\n{'=' * 60}")
    print(f"SCREENING COMPLETE")
    print(f"  Included     : {n_include}")
    print(f"  Excluded     : {n_exclude}")
    print(f"  No full text : {n_no_fulltext}")
    print(f"  Errors       : {n_error}")
    print(f"  Timeouts     : {n_timeout}")
    if screened:
        print(f"  Agreement    : {n_agree}/{screened} ({100 * n_agree // screened}%)")
    print(f"{'=' * 60}")

    return all_results


# ─────────────────────────────────────────────────────────────────────────────
# PART 2 — Variable extraction  (uses pre-parsed sections from screening CSV)
# ─────────────────────────────────────────────────────────────────────────────

def _parse_json_response(raw: str) -> list:
    raw = raw.strip()
    if raw.startswith('```json'):
        raw = raw.split('```json')[1].split('```')[0].strip()
    elif raw.startswith('```'):
        raw = raw.split('```')[1].split('```')[0].strip()
    if '[' not in raw:
        return []
    return json_array_slice(raw)


def _flatten_passages(items) -> list:
    """Normalize a source_passages list: some earlier extraction runs stored
    a raw list-of-spans instead of a single string for one entry, so a few
    items in the list can themselves be lists. Flatten those in place."""
    out = []
    for item in items or []:
        if isinstance(item, list):
            out.extend(str(s) for s in item if s)
        elif item:
            out.append(str(item))
    return out


async def extract_single_paper(
    worker_id: int,
    exposure: str,
    outcome: str,
    pmid: str,
    fulltext: str,
    population: str = "",
    comparator: str = "",
) -> List[Dict[str, Any]] | None:
    """Single-pass variable extraction covering all paper sections. Returns None if every attempt failed."""
    fulltext = strip_references(fulltext)
    peco_parts = [f"--- EXPOSURE ---\n{exposure}", f"--- OUTCOME ---\n{outcome}"]
    if population:
        peco_parts.insert(0, f"--- POPULATION ---\n{population}")
    if comparator:
        peco_parts.append(f"--- COMPARATOR ---\n{comparator}")
    peco_header = "\n\n".join(peco_parts) + "\n\n"

    prompt = (
        f"Extract variables from paper (PMID: {pmid}).\n\n"
        f"{peco_header}"
        f"--- PAPER CONTENT ---\n{fulltext}\n--- END ---"
    )
    variables = []
    for attempt in range(1, EXTRACTION_ATTEMPTS + 1):
        # A new agent per attempt, so a failed exchange is not in its memory
        agent = ChatAgent(system_message=_variable_extraction_task_prompt(), model=extraction_model, step_timeout=600)
        try:
            r = await asyncio.to_thread(agent.step, prompt)
            variables = _parse_json_response(r.msgs[0].content)
            if variables:
                break
            error = "no variables in the reply"
        except Exception as e:
            error = str(e)[:80]
        print(f"  [Worker {worker_id}] Paper {pmid} attempt {attempt}/{EXTRACTION_ATTEMPTS} failed - {error}")
    if not variables:
        return None

    # Stage 2: normalize names + add temporal prefixes (batch per paper)
    if variables:
        norm_agent = ChatAgent(system_message=_normalize_and_temporal_prompt(), model=extraction_model, step_timeout=600)
        norm_prompt = (
            f"{peco_header}"
            f"--- RAW VARIABLES (JSON) ---\n{json.dumps(variables, ensure_ascii=False)}\n--- END ---"
        )
        try:
            nr = await asyncio.to_thread(norm_agent.step, norm_prompt)
            normalized = _parse_json_response(nr.msgs[0].content)
            # conservation guard: only accept if count matches; else keep raw
            if len(normalized) == len(variables):
                variables = normalized
            else:
                print(f"  [Worker {worker_id}] Paper {pmid}: normalize count mismatch "
                      f"({len(normalized)} vs {len(variables)}) — keeping raw")
        except Exception as e:
            print(f"  [Worker {worker_id}] Paper {pmid} normalize ERROR - {str(e)[:50]} — keeping raw")

    for var in variables:
        var['paper_id'] = pmid
    print(f"  [Worker {worker_id}] Paper {pmid}: {len(variables)} variables extracted")
    return variables


async def extract_variables_parallel(
    included_df: pd.DataFrame,
    exposure: str,
    outcome: str,
    num_workers: int = EXTRACTION_WORKERS,
    population: str = "",
    comparator: str = "",
) -> List[Dict[str, Any]]:
    """
    Extract variables from included papers using parallel workers.

    Reads pre-parsed sections (methods, results, discussion, tables) from
    included_df — the full-text screening output filtered to INCLUDE rows.
    """
    print(f"\n{'=' * 60}")
    print(f"VARIABLE EXTRACTION: {len(included_df)} papers | {num_workers} workers")
    print(f"{'=' * 60}")

    rows = included_df.to_dict("records")
    rows_per_worker = max(1, len(rows) // num_workers)

    failed: List[str] = []

    async def worker_batch(worker_id: int, start_idx: int, end_idx: int):
        batch_results = []
        for row in rows[start_idx:end_idx]:
            variables = await extract_single_paper(
                worker_id=worker_id,
                exposure=exposure,
                outcome=outcome,
                pmid=str(row["id"]),
                fulltext=str(row.get("fulltext") or ""),
                population=population,
                comparator=comparator,
            )
            if variables is None:
                failed.append(str(row["id"]))
            else:
                batch_results.extend(variables)
        return batch_results

    worker_tasks = []
    for w in range(num_workers):
        start_idx = w * rows_per_worker
        end_idx = start_idx + rows_per_worker if w < num_workers - 1 else len(rows)
        if start_idx >= len(rows):
            break
        print(f"  Worker {w+1}: papers {start_idx+1}-{end_idx}")
        worker_tasks.append(worker_batch(w + 1, start_idx, end_idx))

    print(f"\nStarting {len(worker_tasks)} parallel workers...")
    worker_results = await asyncio.gather(*worker_tasks)
    all_results = [v for batch in worker_results for v in batch]

    print(f"\n{'=' * 60}")
    print(f"EXTRACTION COMPLETE: {len(all_results)} total variables from {len(rows) - len(failed)}/{len(rows)} papers")
    if failed:
        print(f"⚠️  Extraction failed after {EXTRACTION_ATTEMPTS} attempts for {len(failed)} paper(s): {failed} "
              f"— their variables are missing from this run")
    print(f"{'=' * 60}")

    return all_results


# Embedding blocking for deduplication: names whose average-linkage cosine similarity
# reaches the threshold share a block; each block is deduplicated by one LLM call.
DEDUP_BLOCK_THRESHOLD = 0.5
DEDUP_MAX_BLOCK_NAMES = 30
# Knowledge cards are truncated in the cross-block pass, which only decides merges
DEDUP_GLOBAL_CARD_CHARS = 300

# Transportability check after DAG Stage 1: a variable reported by at most this many papers,
# none of which studied the PECO population ("exact" population_match), is checked for
# whether it exists in the PECO population
TRANSPORT_MAX_FREQUENCY = 1


def _cluster_name(cluster: Dict[str, Any]) -> str:
    return (cluster.get('variable') or cluster.get('name') or
            cluster.get('term') or cluster.get('canonical_name') or
            cluster.get('canonical_variable') or '')


async def _llm_dedup_clusters(
    agent_input: List[Dict[str, Any]],
    peco_header: str,
    label: str,
) -> List[Dict[str, Any]]:
    """
    One LLM deduplication call. Returns clusters whose entry_ids are restricted to the
    input's entry_ids; every input entry the LLM drops or fails on comes back as its own
    singleton cluster (conservation), so a bad response never loses variables.
    """
    valid_ids = {e['entry_id'] for e in agent_input}
    clusters: List[Dict[str, Any]] = []

    sys_msg = BaseMessage.make_assistant_message(
        role_name="Deduplication Agent",
        content=_deduplicate_variable_prompt(),
    )
    dedup_agent = ChatAgent(system_message=sys_msg, model=dedup_model, step_timeout=600)
    user_msg = BaseMessage.make_user_message(
        role_name="User",
        content=(
            f"Here is the PECO element {peco_header}"
            f"Deduplicate the following variables:\n\n"
            f"{json.dumps(agent_input, ensure_ascii=False)}"
        ),
    )
    try:
        response = await asyncio.to_thread(dedup_agent.step, user_msg)
        raw = response.msgs[0].content.strip()
        clusters = json_array_slice(raw) if '[' in raw else []
        if not clusters:
            print(f"  [{label}] malformed deduplication response — keeping entries unmerged")
    except Exception as e:
        print(f"  [{label}] deduplication ERROR - {str(e)[:80]} — keeping entries unmerged")

    placed: set = set()
    kept = []
    for cluster in clusters:
        ids = [eid for eid in cluster.get('entry_ids', [])
               if isinstance(eid, int) and eid in valid_ids and eid not in placed]
        if not ids:
            continue
        placed.update(ids)
        kept.append({**cluster, 'variable': _cluster_name(cluster), 'entry_ids': ids})

    by_id = {e['entry_id']: e for e in agent_input}
    dropped = [eid for eid in sorted(valid_ids) if eid not in placed]
    if dropped and clusters:
        print(f"  [{label}] {len(dropped)} entries missing from LLM output — kept as singletons")
    for eid in dropped:
        kept.append({
            'variable': by_id[eid]['variable'],
            'entry_ids': [eid],
            'knowledge_card': by_id[eid].get('knowledge_card', ''),
        })
    return kept


async def deduplicate_variables(
    variables: List[Dict[str, Any]],
    population: str = "",
    exposure: str = "",
    comparator: str = "",
    outcome: str = "",
    global_pass: bool = True,
) -> List[Dict[str, Any]]:
    """
    Deduplicate variables in three steps, then reattach source passages by entry_id:
      1. Embedding blocking — unique names are embedded and grouped into small blocks
         of related names (average-linkage clustering).
      2. Block pass — each block with 2+ names is deduplicated by its own LLM call,
         in parallel. Single-name blocks merge their identical entries without an LLM.
      3. Global pass — one LLM call over the resulting cluster names catches merges
         embeddings miss (field-equivalent terms such as parity / birth order).
    If embedding fails, everything falls into a single block (the previous behaviour).
    """
    if not variables:
        return []

    print(f"\n{'=' * 60}")
    print(f"Deduplicating {len(variables)} variables (embedding blocks + LLM)...")
    print(f"{'=' * 60}")

    # Prepare input for LLM — include entry_id so we can precisely recover role/source per cluster
    agent_input = [
        {
            'entry_id': idx,
            'variable': var.get('variable', ''),
            'role': var.get('role', ''),
            'knowledge_card': var.get('knowledge_card', ''),
            'paper_id': str(var.get('paper_id', '')).strip(),
        }
        for idx, var in enumerate(variables)
    ]

    peco_parts = [f"--- EXPOSURE ---\n{exposure}", f"--- OUTCOME ---\n{outcome}"]
    if population:
        peco_parts.insert(0, f"--- POPULATION ---\n{population}")
    if comparator:
        peco_parts.append(f"--- COMPARATOR ---\n{comparator}")
    peco_header = "\n\n".join(peco_parts) + "\n\n"

    # Step 1: embedding blocking over unique names
    entries_by_name: Dict[str, List[int]] = {}
    for e in agent_input:
        entries_by_name.setdefault(e['variable'].strip().lower(), []).append(e['entry_id'])
    names = list(entries_by_name)
    try:
        from variable_embedding import embed_texts, average_linkage_blocks
        emb = await asyncio.to_thread(embed_texts, names)
        name_blocks = average_linkage_blocks(emb @ emb.T, DEDUP_BLOCK_THRESHOLD, DEDUP_MAX_BLOCK_NAMES)
    except Exception as e:
        print(f"  Embedding blocking failed ({str(e)[:80]}) — using a single block")
        name_blocks = [list(range(len(names)))]
    multi = [b for b in name_blocks if len(b) > 1]
    print(f"  {len(names)} unique names → {len(name_blocks)} blocks "
          f"({len(multi)} sent to LLM, largest {max((len(b) for b in name_blocks), default=0)} names)")

    # Step 2: block pass
    semaphore = asyncio.Semaphore(5)

    async def dedup_block(block_idx: int, block: List[int]):
        ids = sorted(eid for i in block for eid in entries_by_name[names[i]])
        if len(block) == 1:
            first = agent_input[ids[0]]
            card = next((agent_input[eid]['knowledge_card'] for eid in ids
                         if agent_input[eid]['knowledge_card']), '')
            return [{'variable': first['variable'], 'entry_ids': ids, 'knowledge_card': card}]
        async with semaphore:
            return await _llm_dedup_clusters(
                [agent_input[eid] for eid in ids], peco_header, f"block {block_idx}"
            )

    block_results = await asyncio.gather(*[dedup_block(i, b) for i, b in enumerate(name_blocks)])
    clusters = [c for block in block_results for c in block]
    print(f"  Block pass: {len(clusters)} clusters")

    # Step 3: global pass over cluster names; only multi-cluster merges are applied,
    # untouched clusters keep their block-pass name and full knowledge card
    if global_pass and len(clusters) > 1:
        global_input = []
        for cid, c in enumerate(clusters):
            members = [agent_input[eid] for eid in c['entry_ids']]
            global_input.append({
                'entry_id': cid,
                'variable': c['variable'],
                'role': sorted({m['role'] for m in members if m['role']}),
                'knowledge_card': str(c.get('knowledge_card', ''))[:DEDUP_GLOBAL_CARD_CHARS],
                'paper_id': sorted({m['paper_id'] for m in members if m['paper_id']}),
            })
        merged = await _llm_dedup_clusters(global_input, peco_header, "global")
        new_clusters = []
        for g in merged:
            if len(g['entry_ids']) == 1:
                new_clusters.append(clusters[g['entry_ids'][0]])
                continue
            new_clusters.append({
                'variable': g['variable'],
                'entry_ids': [eid for cid in g['entry_ids'] for eid in clusters[cid]['entry_ids']],
                'knowledge_card': g.get('knowledge_card', ''),
            })
            print(f"  Global merge: {[clusters[cid]['variable'] for cid in g['entry_ids']]} → {g['variable']}")
        clusters = new_clusters
        print(f"  Global pass: {len(clusters)} clusters")

    # Clusters left with the same name are one variable: later steps look variables up by name
    by_name: Dict[str, Dict[str, Any]] = {}
    unique_clusters = []
    for c in clusters:
        key = str(c['variable']).strip().lower()
        first = by_name.get(key)
        if first is None or not key:
            first = {**c, 'entry_ids': list(c['entry_ids'])}
            by_name[key] = first
            unique_clusters.append(first)
        else:
            first['entry_ids'] = list(dict.fromkeys(first['entry_ids'] + c['entry_ids']))
            first['knowledge_card'] = first.get('knowledge_card') or c.get('knowledge_card', '')
    if len(unique_clusters) < len(clusters):
        print(f"  Same-name merge: {len(clusters)} → {len(unique_clusters)} clusters")
    clusters = unique_clusters

    # Reassemble clusters: use entry_ids to precisely recover paper_id, role, source
    deduped = []
    for cluster in clusters:
        variable = cluster['variable']
        entry_ids = cluster['entry_ids']

        paper_ids = []
        source_passages = []
        roles_set: set = set()
        for eid in entry_ids:
            orig = variables[eid]
            pid = str(orig.get('paper_id', '')).strip()
            if pid and pid not in paper_ids:
                paper_ids.append(pid)
            src = orig.get('source', '')
            for s in (src if isinstance(src, list) else [src]):
                if s and str(s) not in source_passages:
                    source_passages.append(str(s))
            role = orig.get('role', '')
            if role:
                roles_set.add(role)

        # Anchors keep exactly their canonical role — never polluted by merged entries
        if "treatment" in roles_set:
            assigned_roles = ["treatment"]
        elif "outcome" in roles_set:
            assigned_roles = ["outcome"]
        else:
            assigned_roles = sorted(roles_set)

        deduped.append({
            'variable': variable,
            'roles': assigned_roles,
            'frequency': len(paper_ids),
            'knowledge_card': cluster.get('knowledge_card', ''),
            'paper_ids': paper_ids,
            'source_passages': source_passages,
        })

    deduped.sort(key=lambda x: x['frequency'], reverse=True)
    print(f"Deduplicated to {len(deduped)} unique variables")
    return deduped


# Level 1 hard rule on generic labels, enforced in code as well: the LLM follows a paper's
# grouping of covariates ("socio-demographic characteristics, indicated by parental age,
# education ...") even when the prompt forbids it, and the grouped variables then disappear
# The grouping word must be the head noun (last word): "home environment" is a generic label,
# "caregiving environment score" is a specific score
LEVEL1_GENERIC_LABEL_RE = re.compile(r"\b(characteristics?|factors?|background|environment|profile)\s*$|sociodemographic", re.I)


def different_persons(person_of: Dict[str, str], parent: str, child: str) -> bool:
    """True when the labels put two variables on different persons. A group variable (parents)
    may hold its members' versions; unlabelled variables are not judged."""
    p, c = person_of.get(parent), person_of.get(child)
    return bool(p and c and p != c and c not in GROUP_PERSON_MEMBERS.get(p, ()))


def enforce_level1_rules(
    roots: List[Dict[str, Any]],
    vars_by_name: Dict[str, Dict[str, Any]],
    person_of: Dict[str, str] = None,
) -> List[Dict[str, Any]]:
    """Unnest children placed under a generic grouping label, and children whose person label
    differs from their parent's (person_of: {variable: person label}); they become roots again."""
    person_of = person_of or {}
    out, freed = [], []
    for root in roots:
        name, children = root['variable'], root.get('children', [])
        if LEVEL1_GENERIC_LABEL_RE.search(name):
            free, why = list(children), "generic label"
        else:
            free, why = [c for c in children if different_persons(person_of, name, c)], "different person"
        if free:
            print(f"  [Level 1 guard] Unnested {free} from '{name}' ({why})")
        out.append({**root, 'children': [c for c in children if c not in free]})
        freed.extend(free)
    for child in freed:
        v = vars_by_name.get(child, {})
        out.append({
            'variable': child,
            'roles': v.get('roles', []),
            'knowledge_card': v.get('knowledge_card', ''),
            'source_passages': v.get('source_passages', []),
            'children': [],
        })
    return out


def enforce_conservation(output_nodes, input_vars):
    placed = set()
    for n in output_nodes:
        placed.add(n['variable'])
        placed.update(n.get('children', []))
    dropped = []
    for v in input_vars:
        if v['variable'] in placed:
            continue
        # A re-added variable keeps its children that are not placed elsewhere
        children = [c for c in v.get('children', []) if c not in placed]
        output_nodes.append({
            'variable': v['variable'],
            'roles': v.get('roles', []),
            'knowledge_card': v.get('knowledge_card', ''),
            'source_passages': v.get('source_passages', []),
            'children': children,
        })
        placed.add(v['variable'])
        placed.update(children)
        dropped.append(v)
    return output_nodes, dropped


def lift_nested_nodes(nodes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep only top-level nodes: a node listed as another node's child is removed from the top level,
    and its own children move up to the top-level node above it, so that nesting two levels deep
    (A > B > C) does not lose C. A child listing that would close a cycle is ignored."""
    parent_of: Dict[str, str] = {}

    def chain(name: str) -> List[str]:
        """The node and the nodes above it, up to its top-level node."""
        out = [name]
        while out[-1] in parent_of:
            out.append(parent_of[out[-1]])
        return out

    for node in nodes:
        for child in node.get('children', []):
            if child not in parent_of and child not in chain(node['variable']):
                parent_of[child] = node['variable']
    by_name = {n['variable']: n for n in nodes}
    for node in nodes:
        top = chain(node['variable'])[-1]
        if top != node['variable']:
            host = by_name[top]
            host['children'] = list(dict.fromkeys(host.get('children', []) + node.get('children', [])))
    return [{**n, 'children': [c for c in n.get('children', []) if c != n['variable']]}
            for n in nodes if n['variable'] not in parent_of]


async def _check_synthesized_parent(
    node: Dict[str, Any],
    member_roots: List[Dict[str, Any]],
    peco_header: str,
) -> bool:
    """Focused LLM check of one Level 2 synthesized parent. Rejects on error:
    unwrapping never loses a variable, a wrong synthesis hides covariates."""
    agent = ChatAgent(system_message=_level2_synthesis_check_prompt(), model=extraction_model)
    members = [{'variable': m['variable'], 'knowledge_card': m.get('knowledge_card', '')} for m in member_roots]
    try:
        r = await asyncio.to_thread(
            agent.step,
            peco_header + f"Proposed parent: {node['variable']}\n\nMembers:\n{json.dumps(members, indent=2)}",
        )
        verdict = json_slice(r.msgs[0].content)
        keep = verdict.get('keep') is True
        reason = verdict.get('reason', 'unparseable response')
    except Exception as e:
        keep, reason = False, f"ERROR - {str(e)[:80]}"
    print(f"  [Level 2 check] '{node['variable']}': {'KEEP' if keep else 'REJECT'} — {reason}")
    return keep


async def _check_transportability(
    var: Dict[str, Any],
    papers: List[Dict[str, str]],
    peco_header: str,
    semaphore: asyncio.Semaphore,
) -> bool:
    """Focused LLM check of one covariate reported only by studies of another population.
    Keeps on error: dropping a real confounder is worse than keeping a noise variable."""
    sources = "\n".join(f"- {p.get('title', '')} (population match: {p.get('population_match', '')})" for p in papers)
    agent = ChatAgent(system_message=_transportability_check_prompt(), model=extraction_model)
    try:
        async with semaphore:
            r = await asyncio.to_thread(
                agent.step,
                peco_header + f"Variable: {var['variable']}\nKnowledge card: {var.get('knowledge_card', '')}\n\n"
                              f"Source studies:\n{sources}",
            )
        verdict = json_slice(r.msgs[0].content)
        keep = verdict.get('transportable') is not False
        reason = verdict.get('reason', 'unparseable response')
    except Exception as e:
        keep, reason = True, f"ERROR - {str(e)[:80]}"
    if not keep:
        print(f"  [Transportability] DROP '{var['variable']}' — {reason}")
    return keep


# Person labels of the node-labelling call: a group person and the members it covers. Nodes
# labelled "caregiver" (a role one person fills) or "other" (unclear) are never grouped by label.
GROUP_PERSON_MEMBERS = {'parents': ('mother', 'father')}
UNGROUPED_PERSONS = {'caregiver', 'other'}
# Labels that name the same unit: the family and the household it lives in
PERSON_ALIASES = {'family': 'household'}
# Constructs that describe the household as a whole: a parent's social class or deprivation is the
# family's socioeconomic position, so a parent's value is grouped with the household's
HOUSEHOLD_CONSTRUCTS = {'socioeconomic composite'}
PARENT_PERSONS = {'mother', 'father', 'parents'}


async def _label_variables(variables: List[Dict[str, Any]], peco_header: str) -> Dict[str, tuple]:
    """
    One labelling call: {variable: (construct, person)}. The LLM only judges each variable on its
    own; grouping and the person checks of Level 1 / Level 2 are done in code from these labels.
    """
    agent_input = [
        {
            'variable': v['variable'],
            'roles': v.get('roles', []),
            'knowledge_card': v.get('knowledge_card', ''),
            'context': str((v.get('source_passages') or [''])[0])[:300],
        }
        for v in variables
    ]
    agent = ChatAgent(system_message=_node_labeling_prompt(), model=extraction_model, token_limit=128000, step_timeout=600)
    try:
        r = await asyncio.to_thread(
            agent.step,
            peco_header + f"Label the following DAG nodes. Output JSON only:\n\n{json.dumps(agent_input, indent=2)}",
        )
        raw = json_slice(r.msgs[0].content).get('labels', [])
    except Exception as e:
        print(f"  [Labels] Skipped — {str(e)[:80]}")
        return {}
    names = {v['variable'] for v in variables}
    labels = {}
    for label in raw:
        name = label.get('node')
        construct = re.sub(r"\s+", " ", str(label.get('construct', '')).strip().lower())
        person = str(label.get('person', '')).strip().lower()
        if name in names and construct and person:
            labels[name] = (construct, PERSON_ALIASES.get(person, person))
    print(f"  [Labels] {len(labels)}/{len(variables)} variable(s) labelled")
    return labels


def group_by_labels(
    names: List[str],
    labels: Dict[str, tuple],
    anchors: set,
    frequency: Dict[str, int],
) -> Dict[str, List[str]]:
    """
    {kept variable: [absorbed variables]}. Variables with the same construct and person form one
    group, kept under its most frequent member; the per-parent
    versions of a construct join its "parents" variable, and a parent's value of a household
    construct joins the household's. Persons labelled "caregiver" are never grouped; a variable
    whose person is "other" (unclear) joins the group of its construct when there is exactly one.
    The treatment and outcome are left out: whether a baseline or prior measurement belongs to
    them is decided by Level 1's anchor rules, not by a shared label.
    """
    def key_of(name: str) -> tuple:
        construct, person = labels[name]
        if construct in HOUSEHOLD_CONSTRUCTS and person in PARENT_PERSONS:
            person = 'household'
        return construct, person

    buckets: Dict[tuple, List[str]] = {}
    for name in names:
        if name in labels and labels[name][1] not in UNGROUPED_PERSONS and name not in anchors:
            buckets.setdefault(key_of(name), []).append(name)
    absorbed: Dict[str, List[str]] = {}
    representative: Dict[tuple, str] = {}
    for key, members in buckets.items():
        keep = max(members, key=lambda m: frequency.get(m, 0))
        representative[key] = keep
        absorbed[keep] = [m for m in members if m != keep]
    for (construct, person), keep in representative.items():
        for member_person in GROUP_PERSON_MEMBERS.get(person, ()):
            member = representative.get((construct, member_person))
            if member:
                absorbed[keep] += [member] + absorbed.pop(member, [])
    for name in names:
        if name in labels and labels[name][1] == 'other' and name not in anchors:
            hosts = [keep for (construct, _), keep in representative.items()
                     if construct == labels[name][0] and keep in absorbed]
            if len(hosts) == 1:
                absorbed[hosts[0]].append(name)
    return {keep: members for keep, members in absorbed.items() if members}


async def build_dag_nodes(
    dedup_results: List[Dict[str, Any]],
    population: str,
    exposure: str,
    comparator: str,
    outcome: str,
    paper_populations: Dict[str, Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """
    Post-deduplication step: assign parent-child structure and identify
    distinct DAG nodes by merging subtypes/instances under their parent.

    paper_populations: optional {paper_id: {"population_match", "title"}} from full-text
    screening. When given, rare variables reported only by studies of another population
    are checked after Stage 1 for whether they exist in the PECO population.
    """
    if not dedup_results:
        return []

    print(f"\n{'=' * 60}")
    print(f"Building DAG node structure from {len(dedup_results)} deduplicated variables...")
    print(f"{'=' * 60}")

    agent_input = [
        {
            "variable": v.get("variable", ""),
            "roles": v.get("roles", []),
            "knowledge_card": v.get("knowledge_card", ""),
            "source_passages": v.get("source_passages", [])[:5],
        }
        for v in dedup_results
    ]

    # Transportability candidates are chosen in code: rare variables whose source papers
    # all studied another population. The LLM only judges these, after Stage 1.
    transport_candidates: Dict[str, List[Dict[str, str]]] = {}
    if paper_populations:
        for v in dedup_results:
            pids = list(dict.fromkeys(str(p) for p in v.get("paper_ids", [])))
            papers = [paper_populations.get(p, {}) for p in pids]
            if (pids and len(pids) <= TRANSPORT_MAX_FREQUENCY
                    and all(p.get("population_match") in ("partial", "mismatch") for p in papers)
                    and not {"treatment", "outcome"} & set(v.get("roles", []))):
                transport_candidates[v.get("variable", "")] = papers

    peco_parts = [f"--- EXPOSURE ---\n{exposure}", f"--- OUTCOME ---\n{outcome}"]
    if population:
        peco_parts.insert(0, f"--- POPULATION ---\n{population}")
    if comparator:
        peco_parts.append(f"--- COMPARATOR ---\n{comparator}")
    peco_header = "\n\n".join(peco_parts) + "\n\n"

    json_only = "Return ONLY a valid JSON array. No reasoning, markdown, headings, or preamble.\n\n"

    # Pass 1: Stage 1 filtering. The model returns only {variable, roles} for survivors; knowledge_card
    # and source_passages are reattached from agent_input instead of being retyped by the model.
    print("  [DAG pass 1/3] Filtering variables...")
    agent1 = ChatAgent(system_message=_build_dag_stage1_prompt(), model=extraction_model, token_limit=128000, step_timeout=600)
    r1 = await asyncio.to_thread(
        agent1.step,
        json_only + peco_header + f"Filter the following variables. Output JSON only:\n\n{json.dumps(agent_input, indent=2)}",
    )
    filtered_vars_raw = _parse_json_response(r1.msgs[0].content)
    if not filtered_vars_raw:
        return []
    agent_input_by_name = {v["variable"]: v for v in agent_input}
    filtered_vars = []
    for fv in filtered_vars_raw:
        name = fv.get("variable", "")
        orig = agent_input_by_name.get(name)
        filtered_vars.append({
            "variable": name,
            "roles": fv.get("roles", (orig or {}).get("roles", [])),
            "knowledge_card": (orig or {}).get("knowledge_card", ""),
            "source_passages": (orig or {}).get("source_passages", []),
        })
    print(f"  [DAG pass 1/3] {len(agent_input)} → {len(filtered_vars)} variables after filtering")
    kept_names = {v["variable"] for v in filtered_vars}
    print(f"  [DAG pass 1/3] Removed: {[v['variable'] for v in agent_input if v['variable'] not in kept_names]}")

    # Pass 1b: transportability check on Stage 1 survivors that are candidates
    to_check = [v for v in filtered_vars if v["variable"] in transport_candidates]
    if to_check:
        print(f"  [Transportability] Checking {len(to_check)} variable(s) reported only by "
              f"studies of another population...")
        semaphore = asyncio.Semaphore(5)
        verdicts = await asyncio.gather(*[
            _check_transportability(v, transport_candidates[v["variable"]], peco_header, semaphore)
            for v in to_check
        ])
        dropped = {v["variable"] for v, keep in zip(to_check, verdicts) if not keep}
        filtered_vars = [v for v in filtered_vars if v["variable"] not in dropped]
        print(f"  [Transportability] Kept {len(to_check) - len(dropped)}/{len(to_check)}; "
              f"{len(filtered_vars)} variables remain")

    # Pass 1c: every variable is labelled with its construct and person; variables with the same
    # construct and person (and a parental variable with its per-parent versions) are grouped in
    # code. Level 1 sees one representative per group, and the person labels guard Level 1 / 2.
    labels = await _label_variables(filtered_vars, peco_header)
    person_of = {name: label[1] for name, label in labels.items()}
    anchors = {v['variable'] for v in filtered_vars if {'treatment', 'outcome'} & set(v.get('roles', []))}
    frequency = {v.get('variable', ''): v.get('frequency', 0) for v in dedup_results}
    label_groups = group_by_labels([v['variable'] for v in filtered_vars], labels, anchors, frequency)
    for keep, members in label_groups.items():
        print(f"  [Labels] '{keep}' <- {members} ({' | '.join(labels[keep])})")
    absorbed_by_label = {m for members in label_groups.values() for m in members}
    filtered_by_name_pre = {v['variable']: v for v in filtered_vars}
    level1_input = []
    for v in filtered_vars:
        if v['variable'] in absorbed_by_label:
            continue
        members = label_groups.get(v['variable'], [])
        roles = v.get('roles', []) if v['variable'] in anchors else list(dict.fromkeys(
            v.get('roles', []) + [r for m in members for r in filtered_by_name_pre[m].get('roles', [])]))
        level1_input.append({**v, 'roles': roles})

    # Pass 2: Level 1 vertical merges
    # Same reattachment pattern: the model only returns {variable, roles, children}.
    print("  [DAG pass 2/3] Applying vertical merges...")
    agent2 = ChatAgent(system_message=_build_dag_level1_prompt(), model=extraction_model, token_limit=128000, step_timeout=600)
    r2 = await asyncio.to_thread(
        agent2.step,
        json_only + peco_header + f"Apply vertical parent-child merging to the following variables. Output JSON only:\n\n{json.dumps(level1_input, indent=2)}",
    )
    level1_roots_raw = _parse_json_response(r2.msgs[0].content)
    if not level1_roots_raw:
        return []
    filtered_by_name = {v['variable']: v for v in filtered_vars}
    level1_roots = []
    for root in level1_roots_raw:
        name = root.get('variable', '')
        orig = filtered_by_name.get(name)
        level1_roots.append({
            'variable': name,
            'roles': root.get('roles', (orig or {}).get('roles', [])),
            'knowledge_card': (orig or {}).get('knowledge_card', ''),
            'source_passages': (orig or {}).get('source_passages', []),
            'children': root.get('children', []),
        })
    level1_roots = enforce_level1_rules(level1_roots, filtered_by_name, person_of)
    # Re-attach the label groups: absorbed variables go wherever their representative ended up
    parent_of = {c: r['variable'] for r in level1_roots for c in r.get('children', [])}
    roots_by_name = {r['variable']: r for r in level1_roots}
    for keep, members in label_groups.items():
        host = roots_by_name.get(parent_of.get(keep, keep))
        if host is not None:
            host['children'] = list(dict.fromkeys(host.get('children', []) + members))
    level1_roots, l1_dropped = enforce_conservation(level1_roots, filtered_vars)
    if l1_dropped:
        print(f"  [Level 1 conservation] Recovered {len(l1_dropped)} dropped variable(s): "
              + ", ".join(v['variable'] for v in l1_dropped))
    # A generic grouping label left without children is not a variable of its own
    wrappers = list(dict.fromkeys(
        r['variable'] for r in level1_roots
        if LEVEL1_GENERIC_LABEL_RE.search(r['variable']) and not r.get('children')
        and not {'treatment', 'outcome'} & set(r.get('roles', []))
    ))
    if wrappers:
        print(f"  [Level 1 guard] Dropped generic labels without children: {wrappers}")
        level1_roots = [r for r in level1_roots if r['variable'] not in wrappers]
        filtered_vars = [v for v in filtered_vars if v['variable'] not in wrappers]
    print(f"  [DAG pass 2/3] {len(level1_roots)} Level 1 roots")

    # Pass 3: Level 2 horizontal aggregation → final DAG nodes. The model omits knowledge_card for roots
    # carried over unchanged; only newly synthesized parents get a model-authored one.
    print("  [DAG pass 3/3] Applying horizontal aggregation...")
    agent3 = ChatAgent(system_message=_build_dag_level2_prompt(), model=extraction_model, token_limit=128000, step_timeout=600)
    r3 = await asyncio.to_thread(
        agent3.step,
        json_only + peco_header + f"Apply horizontal aggregation to the following Level 1 roots. Output JSON only:\n\n{json.dumps(level1_roots, indent=2)}",
    )
    dag_nodes_raw = _parse_json_response(r3.msgs[0].content)
    if not dag_nodes_raw:
        return []
    level1_roots_by_name = {r['variable']: r for r in level1_roots}
    dag_nodes = []
    for node in dag_nodes_raw:
        name = node.get('variable', '')
        orig = level1_roots_by_name.get(name)
        if orig is None:
            # Synthesized parent: must group at least two Level 1 roots, otherwise it only
            # renames one root and hides it — unwrap it back to the root(s) it contains
            member_roots = [c for c in node.get('children', []) if c in level1_roots_by_name]
            if len(member_roots) < 2:
                print(f"  [Level 2 guard] Rejected synthesized parent '{name}' "
                      f"({len(member_roots)} root(s): {member_roots})")
                dag_nodes.extend(dict(level1_roots_by_name[c]) for c in member_roots)
                continue
            persons = {person_of[c] for c in member_roots if c in person_of}
            if len(persons) > 1:
                print(f"  [Level 2 guard] Rejected synthesized parent '{name}' (different persons: {sorted(persons)})")
                dag_nodes.extend(dict(level1_roots_by_name[c]) for c in member_roots)
                continue
            print(f"  [Level 2] Synthesized '{name}' <- {member_roots}")
        dag_nodes.append({
            'variable': name,
            'roles': node.get('roles', (orig or {}).get('roles', [])),
            'knowledge_card': orig.get('knowledge_card', '') if orig else (node.get('knowledge_card', '') or ''),
            'source_passages': (orig or {}).get('source_passages', []),
            # A carried-over root keeps its Level 1 children even if the model leaves them out
            'children': list(dict.fromkeys((orig or {}).get('children', []) + node.get('children', []))),
        })

    # Verify each surviving synthesized parent with a focused check; unwrap rejected ones
    synthesized = [n for n in dag_nodes if n['variable'] not in level1_roots_by_name]
    if synthesized:
        verdicts = await asyncio.gather(*[
            _check_synthesized_parent(
                n, [level1_roots_by_name[c] for c in n['children'] if c in level1_roots_by_name], peco_header
            )
            for n in synthesized
        ])
        rejected = {n['variable'] for n, keep in zip(synthesized, verdicts) if not keep}
        unwrapped = []
        for n in dag_nodes:
            if n['variable'] in rejected:
                unwrapped.extend(dict(level1_roots_by_name[c]) for c in n['children'] if c in level1_roots_by_name)
            else:
                unwrapped.append(n)
        dag_nodes = unwrapped

    # An unwrapped root may also have been emitted on its own — keep its first occurrence
    seen_top: set[str] = set()
    dag_nodes = [n for n in dag_nodes
                 if not (n['variable'] in seen_top or seen_top.add(n['variable']))]

    # A Level 1 root placed under another node takes its own Level 1 children with it
    nested = {c for n in dag_nodes for c in n['children']}
    for n in dag_nodes:
        for root_name in [c for c in n['children'] if c in level1_roots_by_name and c != n['variable']]:
            moved = [c for c in level1_roots_by_name[root_name].get('children', []) if c not in nested]
            n['children'] = n['children'] + moved
            nested.update(moved)

    # Build flat list of all Level 1 variables (roots + children) for conservation check
    filtered_by_name = {v['variable']: v for v in filtered_vars}
    seen_l2: set[str] = set()
    level1_all_vars: list[dict] = []
    for root in level1_roots:
        if root['variable'] not in seen_l2:
            level1_all_vars.append(root)
            seen_l2.add(root['variable'])
        for child_name in root.get('children', []):
            if child_name not in seen_l2:
                level1_all_vars.append(filtered_by_name.get(child_name, {
                    'variable': child_name, 'roles': [], 'knowledge_card': '', 'source_passages': []
                }))
                seen_l2.add(child_name)
    dag_nodes, l2_dropped = enforce_conservation(dag_nodes, level1_all_vars)
    if l2_dropped:
        print(f"  [Level 2 conservation] Recovered {len(l2_dropped)} dropped variable(s): "
              + ", ".join(v['variable'] for v in l2_dropped))

    # Remove top-level entries that are children of another node; their children move up with them
    dag_nodes = lift_nested_nodes(dag_nodes)

    # Merge paper_ids, source_passages, frequency back from dedup results.
    # A node stands for its children too, so its papers are those of the node and all its children.
    # For synthetic parent nodes (not in dedup_by_name), the passages are aggregated from children.
    dedup_by_name = {v["variable"]: v for v in dedup_results}
    for node in dag_nodes:
        name = node.get("variable", "")
        orig = dedup_by_name.get(name)
        members = ([orig] if orig else []) + [dedup_by_name.get(c, {}) for c in node.get("children", [])]
        node["paper_ids"] = list(dict.fromkeys(p for m in members for p in m.get("paper_ids", [])))
        node["frequency"] = len(node["paper_ids"])
        if orig:
            node["source_passages"] = _flatten_passages(orig.get("source_passages", []))
        else:
            # Synthetic parent — aggregate from children
            node["source_passages"] = [p for m in members for p in _flatten_passages(m.get("source_passages", []))]

    for node in dag_nodes:
        if node['variable'] in labels:
            node['construct'], node['person'] = labels[node['variable']]

    print(f"DAG structure: {len(dag_nodes)} distinct nodes")
    return dag_nodes


async def generate_knowledge_card(
    exposure: str,
    outcome: str,
    raw_json_path: str,
    save_folder: str = None,
) -> List[Dict[str, Any]]:
    """
    Enrich raw extracted variables with knowledge cards via terminology lookup.

    Reads raw variables from raw_json_path, saves an intermediate knowledge_card
    JSON, then merges the cards back into each variable entry.

    Returns the enriched variable list.
    """
    print(f"\n{'=' * 60}")
    print(f"Enriching variables with knowledge cards...")
    from terminology_enriched import EnrichedTerminologyLookup

    def build_path(fn):
        return os.path.join(save_folder, fn) if save_folder else fn

    with open(raw_json_path, 'r', encoding='utf-8') as f:
        raw_variables = json.load(f)

    lookup = EnrichedTerminologyLookup(config_path="config/web_browser.json")
    knowledge_card_json = build_path(f"knowledge_card_{exposure}_{outcome}.json")
    enriched_json_path = await lookup.process_raw_variable_enriched(
        input_json=raw_json_path,
        output_json=knowledge_card_json,
        num_workers=5,
    )
    print(f"Enriched knowledge cards saved to: {enriched_json_path}")

    print(f"\n{'=' * 60}")
    print(f"Merging knowledge cards...")

    with open(enriched_json_path, 'r', encoding='utf-8') as f:
        enriched_data = json.load(f)

    knowledge_lookup = {
        entry['term'].strip().lower(): entry['knowledge card']
        for entry in enriched_data
    }

    enriched_results = []
    for entry in raw_variables:
        variable_name = entry.get('variable', '').strip().lower()
        enriched_entry = entry.copy()
        enriched_entry['knowledge_card'] = knowledge_lookup.get(variable_name, "")
        enriched_results.append(enriched_entry)

    print(f"Attached knowledge cards to {len(enriched_results)} variables")
    return enriched_results

# ─────────────────────────────────────────────────────────────────────────────
# Orchestration
# ─────────────────────────────────────────────────────────────────────────────

async def run_fulltext_screening(
    input_df: pd.DataFrame,
    exposure: str,
    outcome: str,
    save_folder: str = None,
    population: str = None,
    comparison: str = None,
    resource_folder: str = 'test_case/low_dose_resource',
) -> pd.DataFrame:
    """
    Part 1: Full-text screening.

    Reads PMIDs and DOIs from input_df ('id' and 'doi' columns required).
    Saves three files and returns the included-only DataFrame.
    resource_folder: folder of local {pmid}.pdf files, used before any remote source.

    Output files:
      fulltext_screen_{exposure}_{outcome}.csv         — all papers
      fulltext_screen_{exposure}_{outcome}_details.json — audit trail
      fulltext_screen_{exposure}_{outcome}_included.csv — INCLUDE rows
            (with methods/results/discussion/tables ready for extraction)
    """
    import re
    # Sanitized for filenames only (spaces, parentheses, slashes, ...); prompts get the PECO text as written
    exposure_slug = re.sub(r'[^\w\-]', '_', exposure).strip('_')
    outcome_slug = re.sub(r'[^\w\-]', '_', outcome).strip('_')
    if save_folder:
        os.makedirs(save_folder, exist_ok=True)

    def build_path(save_folder, fn):
        return os.path.join(save_folder, fn) if save_folder else fn

    screener = FullTextScreener(
        exposure=exposure,
        outcome=outcome,
        population=population or "any population",
        comparison=comparison or "any comparison",
        include_threshold=1.0,
    )

    print(f"\n{'=' * 60}")
    print(f"FULL-TEXT SCREENING SETUP")
    print(f"{'=' * 60}")
    screener.generate_criteria()
    n_criteria   = len(screener.content_criteria)
    criteria_text = "\n".join(f"{i+1}. {c}" for i, c in enumerate(screener.content_criteria))
    print(f"Generated {n_criteria} criteria:")
    for i, c in enumerate(screener.content_criteria):
        print(f"  {i+1}. {c}")

    research_question = f"Does {exposure} affect {outcome} in {population or 'any population'}?"
    print(f"\nDeriving reviewer personas...")
    personas = screener._derive_personas(research_question)
    print(f"Reviewer 1: {personas[0]['role_name']}")
    print(f"Reviewer 2: {personas[1]['role_name']}")
    print(f"Decision rule: INCLUDE if at least one reviewer votes INCLUDE")

    screen_results = await screen_papers_parallel(
        paper_list=input_df["id"].astype(str).tolist(),
        paper_doi_list=input_df["doi"].tolist(),
        screener=screener,
        personas=personas,
        criteria_text=criteria_text,
        n_criteria=n_criteria,
        num_workers=FULLTEXT_SCREEN_PROCESSES,
        resource_folder=resource_folder,
    )

    # Merge screening columns back onto input df
    screen_cols = [
        "fulltext_decision",
        "fulltext_reviewer_1_decision", "fulltext_reviewer_1_rationale",
        "fulltext_reviewer_2_decision", "fulltext_reviewer_2_rationale",
        "fulltext_agreement",
        "population_match",
        "fulltext",
    ]
    screen_map = {r["id"]: r for r in screen_results}
    result_df  = input_df.copy()
    result_df["id"] = result_df["id"].astype(str)
    for col in screen_cols:
        result_df[col] = result_df["id"].map(
            lambda pid, c=col: screen_map.get(pid, {}).get(c, "")
        )

    included_df = result_df[result_df["fulltext_decision"] == "INCLUDE"].copy()

    # Save CSV with only id + review columns (no full text)
    save_cols = [c for c in result_df.columns if c != "fulltext"]
    all_csv = build_path(save_folder, f"fulltext_screen_{exposure_slug}_{outcome_slug}.csv")
    result_df[save_cols].to_csv(all_csv, index=False, encoding='utf-8-sig')
    print(f"\nSaved all papers ({len(result_df)}) → {all_csv}")

    included_csv = build_path(save_folder, f"fulltext_screen_{exposure_slug}_{outcome_slug}_included.csv")
    included_df[save_cols].to_csv(included_csv, index=False, encoding='utf-8-sig')
    print(f"Saved included papers ({len(included_df)}) → {included_csv}")

    # Save audit trail JSON
    details_json = build_path(save_folder, f"fulltext_screen_{exposure_slug}_{outcome_slug}_details.json")
    with open(details_json, "w", encoding="utf-8") as f:
        json.dump(
            {
                "peco": {
                    "population": screener.population,
                    "exposure": screener.exposure,
                    "comparison": screener.comparison,
                    "outcome": screener.outcome,
                },
                "criteria": screener.content_criteria,
                "reviewers": [
                    {"role_name": p["role_name"], "persona": p["persona"]}
                    for p in personas
                ],
                "decision_rule": "INCLUDE if at least one reviewer votes INCLUDE",
                "screening_results": screen_results,
            },
            f, indent=2, ensure_ascii=False,
        )
    print(f"Saved details → {details_json}")

    return included_df


async def run_variable_extraction(
    included_df: pd.DataFrame,
    exposure: str,
    outcome: str,
    save_folder: str = None,
    population: str = "",
    comparator: str = "",
) -> pd.DataFrame:
    """
    Part 2: Variable extraction from pre-screened, pre-parsed papers.

    Reads sections (methods/results/discussion/tables) from included_df
    — the INCLUDE output of run_fulltext_screening — so no re-fetching needed.

    Saves:
      extracted_variables_{exposure}_{outcome}_raw.csv
      extracted_variables_{exposure}_{outcome}_deduplicated.csv
    """
    import re
    # Sanitized for filenames only; prompts get the PECO text as written
    exposure_slug = re.sub(r'[^\w\-]', '_', exposure).strip('_')
    outcome_slug = re.sub(r'[^\w\-]', '_', outcome).strip('_')
    if save_folder:
        os.makedirs(save_folder, exist_ok=True)

    def build_path(fn):
        return os.path.join(save_folder, fn) if save_folder else fn

    # Extract variables
    raw_variables = await extract_variables_parallel(
        included_df, exposure, outcome, num_workers=EXTRACTION_WORKERS,
        population=population, comparator=comparator,
    )

    if not raw_variables:
        print("No variables extracted.")
        return pd.DataFrame()

    # Save raw
    raw_json_path = build_path(f"extracted_variables_{exposure_slug}_{outcome_slug}_raw.json")
    with open(raw_json_path, 'w', encoding='utf-8') as f:
        json.dump(raw_variables, f, ensure_ascii=False, indent=2)
    print(f"\nRaw: {len(raw_variables)} variable entries → {raw_json_path}")

  
    # Enrich variables with knowledge cards
    enriched_results = await generate_knowledge_card(
        exposure_slug, outcome_slug, raw_json_path, save_folder
    )

    # Deduplicate
    dedup_results = await deduplicate_variables(
        enriched_results,
        population=population,
        exposure=exposure,
        comparator=comparator,
        outcome=outcome,
    )

    dedup_json = build_path(f"extracted_variables_{exposure_slug}_{outcome_slug}_deduplicated.json")
    with open(dedup_json, 'w', encoding='utf-8') as f:
        json.dump(dedup_results, f, ensure_ascii=False, indent=2)
    print(f"\nDeduplicated: {len(dedup_results)} unique entries → {dedup_json}")

    # Build DAG node structure; population_match from full-text screening drives the
    # transportability check (absent in results screened before that field existed)
    paper_populations = None
    if "population_match" in included_df.columns:
        paper_populations = {
            str(row["id"]): {"population_match": str(row["population_match"]).strip().lower(),
                             "title": str(row.get("title", ""))}
            for _, row in included_df.iterrows()
        }
    dag_results = await build_dag_nodes(
        dedup_results,
        population, exposure,
        comparator, outcome,
        paper_populations=paper_populations,
    )

    dag_json = build_path(f"extracted_variables_{exposure_slug}_{outcome_slug}_dag.json")
    with open(dag_json, 'w', encoding='utf-8') as f:
        json.dump(dag_results, f, ensure_ascii=False, indent=2)
    print(f"DAG nodes: {len(dag_results)} distinct nodes → {dag_json}")

    rows = []
    for entry in dag_results:
        pids     = entry.get("paper_ids", [])
        passages = _flatten_passages(entry.get("source_passages", []))
        roles    = entry.get("roles", [])
        rows.append({
            "variable":        entry.get("variable", ""),
            "roles":           " | ".join(roles),
            "frequency":       entry.get("frequency", len(pids)),
            "knowledge_card":  entry.get("knowledge_card", ""),
            "children":        " | ".join(entry.get("children", [])),
            "paper_ids":       " | ".join(str(p) for p in pids),
            "source_passages": " | ".join(passages),
        })

    df = pd.DataFrame(rows)
    if df.empty:
        print("No DAG nodes generated; returning empty dataframe.")
        return pd.DataFrame(columns=[
            "variable",
            "roles",
            "frequency",
            "knowledge_card",
            "children",
            "paper_ids",
            "source_passages",
        ])
    df = df.sort_values("frequency", ascending=False).reset_index(drop=True)

    dag_csv = build_path(f"extracted_variables_{exposure_slug}_{outcome_slug}_dag.csv")
    df.to_csv(dag_csv, index=False, encoding="utf-8")
    print(f"DAG nodes CSV → {dag_csv}")

    print(f"\nTop DAG nodes by frequency:")
    print(df[["variable", "frequency", "children"]].head(20).to_string(index=False))

    return df


if __name__ == "__main__":
    save_folder  = ""

    peco_elements_json = """
    """


    peco_elements = parse_peco_json(peco_elements_json)
    peco_values = extract_peco_values(peco_elements)

    async def pipeline():
        # Part 1 — full-text screening
        details_path = ""
        with open(details_path, "r", encoding="utf-8") as f:
            details = json.load(f)

        included_df = pd.DataFrame(
            [r for r in details["screening_results"] if r.get("fulltext_decision") == "INCLUDE"]
        )
        

        # Part 2 — variable extraction (only on included papers)
        if not included_df.empty:
            await run_variable_extraction(
                included_df=included_df,
                exposure=peco_values['exposure'],
                outcome=peco_values['outcome'],
                save_folder=save_folder,
                population=peco_values['population'],
                comparator=peco_values['comparison'],
            )

    asyncio.run(pipeline())
