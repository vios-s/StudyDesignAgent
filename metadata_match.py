"""
metadata_match.py

Match DAG variables to a metadata SQLite database (the feasibility check of the adjustment set):
1. An LLM writes a structured query plan per variable: record categories, anchor terms with synonyms,
   qualifiers, exclusion terms, and whether the variable is recorded directly or must be derived.
2. Two-stage search. Stage 1 screens the dataset overviews for candidate datasets (record categories,
   category words and anchors). Stage 2 searches the table and column descriptions inside them; there a
   column of the record category (e.g. a diagnosis code column) is a candidate even when it names no
   anchor, because coded records hold their concepts as values. If the candidate datasets yield no match,
   every dataset is searched by anchors (fallback).
3. Columns are ranked by their anchor words, each weighted by its specificity in the catalogue (inverse
   document frequency): a word most columns share counts little, a rare word much, a whole anchor most.
4. An LLM verifies the top candidates: for each person the variable covers it picks the columns that
   measure it, and classifies the match as direct_match / derivable / not_found (not available).
   When it finds nothing, or not every person, the terms it suggests are searched once more, with the
   words for the code columns of the variable's coded record categories (e.g. "diagnosis code").

Any catalogue with a dataset-overview table and column descriptions works: the dataset / table / column
schema (_dataset_overview, _table_metadata, _column_metadata) is joined, other schemas are read table by table.

Usage:
    python metadata_match.py \
        --dag <save_folder>/extracted_variables_<E>_<O>_dag_adjustment_metadata_match_input.json \
        --db metadata_database/<dataset>_db/<dataset>_metadata.db \
        --out <save_folder>/metadata_match_results.csv
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import math
import os
import re
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from camel.agents import ChatAgent
from dotenv import load_dotenv
from prompts.metadata_process import _metadata_keyword_system_prompt, _metadata_verification_prompt
from utils import create_model

load_dotenv()


# ---------------------------------------------------------------------------
# LLM model
# ---------------------------------------------------------------------------

_model = create_model("openai/gpt-5.4", {"temperature": 0.1, "max_tokens": 4096})


# ---------------------------------------------------------------------------
# Utilities
# ---------------------------------------------------------------------------

SQLITE_TEXT_TYPES = ("TEXT", "VARCHAR", "CHAR", "CLOB", "STRING")

CORE_METADATA_TABLES = {"_dataset_overview", "_table_metadata", "_column_metadata"}

GENERIC_ANCHOR_STOPWORDS = {
    "record",
    "records",
    "data",
    "patient",
    "patients",
    "health",
    "clinical",
    "information",
    "event",
    "events",
    "field",
    "fields",
    "value",
    "values",
    "code",
    "codes",
    "score",
    "scores",
    "date",
    "dates",
}


def split_alternatives(values: Any) -> list[Any]:
    """Split keywords that join alternatives ("urban/rural", "income or wealth") into one
    keyword per alternative, so each alternative is searched on its own."""
    if not isinstance(values, list):
        return values
    out: list[Any] = []
    for value in values:
        parts = re.split(r"\s*/\s*|\s+or\s+", value) if isinstance(value, str) else [value]
        out.extend(p for p in parts if not isinstance(p, str) or p.strip())
    return out


def clean_keyword_list(values: Any, max_len: int | None = None) -> list[str]:
    """Normalise a list of keywords."""
    if not isinstance(values, list):
        return []

    cleaned: list[str] = []
    seen: set[str] = set()

    for value in values:
        if value is None:
            continue
        kw = str(value).strip()
        if not kw:
            continue
        key = kw.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(kw)

    if max_len is not None:
        cleaned = cleaned[:max_len]
    return cleaned


def remove_generic_anchor_terms(anchor_keywords: list[str]) -> list[str]:
    """Remove anchors that are too generic to confirm a variable match."""
    filtered = []
    for kw in anchor_keywords:
        if kw.lower().strip() in GENERIC_ANCHOR_STOPWORDS:
            continue
        filtered.append(kw)
    return filtered


def sql_identifier(name: str) -> str:
    """Safely quote SQLite identifiers."""
    return '"' + name.replace('"', '""') + '"'


def unique_keywords(values: list[str]) -> list[str]:
    """Deduplicate while preserving order."""
    output: list[str] = []
    seen: set[str] = set()
    for value in values:
        item = str(value).strip()
        key = item.lower()
        if not item or key in seen:
            continue
        seen.add(key)
        output.append(item)
    return output


KEYWORD_STOPWORDS = {"a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"}


IRREGULAR_PLURALS = {
    "children": "child", "people": "person", "women": "woman", "men": "man", "feet": "foot",
    "teeth": "tooth", "mice": "mouse", "geese": "goose", "wives": "wife",
    "knives": "knife", "halves": "half", "selves": "self", "data": "datum", "criteria": "criterion",
}


def word_tokens(text: str) -> list[str]:
    """Lowercase word tokens with possessive and plural endings removed ("Mother's" → "mother",
    "families" → "family", "children" → "child"), and the adjective of an -osis noun turned into
    the noun ("diagnostic" → "diagnosis")."""
    tokens: list[str] = []
    for tok in re.findall(r"[a-z0-9]+(?:'s)?", text.lower().replace("’", "'")):
        tok = tok.removesuffix("'s")
        if tok in IRREGULAR_PLURALS:
            tok = IRREGULAR_PLURALS[tok]
        elif len(tok) > 4 and tok.endswith("ies"):
            tok = tok[:-3] + "y"
        elif len(tok) > 3 and tok.endswith("s") and not tok.endswith(("ss", "sis")):
            tok = tok[:-1]
        if tok.endswith("ostic"):
            tok = tok[:-4] + "sis"
        tokens.append(tok)
    return tokens


# Endings that turn a word into a longer form of the same word ("education" → "educational",
# "catheter" → "catheterisation"); other extensions are different words ("count" → "county")
WORD_FORM_SUFFIXES = {
    "s", "es", "d", "ed", "ing", "al", "ally", "ly", "er", "ers", "ion", "ions", "ation", "ations",
    "ise", "ised", "ize", "ized", "isation", "ization", "ment", "ments", "ity", "ive", "ic", "ical",
    "ial", "ian", "ness", "ship", "hood",
}


def is_word_form(token: str, word: str) -> bool:
    """Whether a text token is the word or (for words of five or more letters) a longer form of it."""
    return token == word or (len(word) >= 5 and token.startswith(word) and token[len(word):] in WORD_FORM_SUFFIXES)


def content_words(keyword: str) -> list[str]:
    """The words of a keyword that must be found (stopwords dropped), without repeats."""
    return list(dict.fromkeys(t for t in word_tokens(keyword) if t not in KEYWORD_STOPWORDS))


def normalise_child_terms(children: Any) -> list[str]:
    """Extract searchable child term strings from a DAG node's children field."""
    if not isinstance(children, list):
        return []

    terms: list[str] = []
    seen: set[str] = set()
    for child in children:
        if isinstance(child, dict):
            value = (
                child.get("variable")
                or child.get("term")
                or child.get("name")
                or child.get("label")
                or ""
            )
        else:
            value = child

        term = str(value).strip()
        key = term.lower()
        if not term or key in seen:
            continue
        seen.add(key)
        terms.append(term)

    return terms


def extract_json_object(content: str) -> dict[str, Any]:
    """Extract the first JSON object from an LLM response."""
    content = content.strip()

    # Prefer direct JSON parsing.
    try:
        obj = json.loads(content)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass

    # Fallback: extract first {...} block.
    match = re.search(r"\{.*\}", content, flags=re.DOTALL)
    if not match:
        raise ValueError(f"Could not find JSON object in LLM response:\n{content}")

    obj = json.loads(match.group())
    if not isinstance(obj, dict):
        raise ValueError(f"LLM JSON response is not an object:\n{content}")
    return obj


# ---------------------------------------------------------------------------
# Metadata catalogue: dataset overviews and columns, tokenised once per database
# ---------------------------------------------------------------------------

DATASET_OVERVIEW_TABLE = "_dataset_overview"
# Field that names the dataset of an overview row / of a column row, and the dataset's display name
OVERVIEW_KEY_FIELDS = ("dataset_id", "dataset_name", "dataset", "name")
COLUMN_DATASET_FIELDS = ("dataset_id", "dataset_name", "dataset")
DATASET_NAME_FIELDS = ("name", "title", "dataset_name", "dataset")
# Fields that identify a dataset or a storage type rather than describe a variable: words found only there
# (e.g. "child" in a dataset name) are not column evidence. Dataset descriptions are searched in stage 1.
NON_DESCRIPTIVE_FIELDS = {"dataset_id", "dataset_name", "dataset", "dataset_summary", "dataset_keywords",
                          "data_type", "original_data_type", "type", "sensitive"}
# Fields that describe the table a column belongs to: every column of the table shares them, so a word found
# only there is weaker evidence for the column than a word in its own name or description
CONTEXT_FIELDS = {"table_name", "table_description"}
CONTEXT_WEIGHT = 0.5
# Dataset summaries longer than this are cut in the catalogue overview shown to the verifier
SUMMARY_CHARS = 200


def get_text_columns(conn: sqlite3.Connection) -> dict[str, list[str]]:
    """Return {table_name: [text_column, ...]} for every table in the DB."""
    cursor = conn.cursor()
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    tables = [row[0] for row in cursor.fetchall()]

    schema: dict[str, list[str]] = {}

    for table in tables:
        cursor.execute(f"PRAGMA table_info({sql_identifier(table)})")
        cols = cursor.fetchall()

        text_cols: list[str] = []
        for col in cols:
            # col tuple: cid, name, type, notnull, dflt_value, pk
            col_name = col[1]
            col_type = (col[2] or "").upper()

            if (
                col_type == ""
                or col_type in SQLITE_TEXT_TYPES
                or "TEXT" in col_type
                or "CHAR" in col_type
                or "CLOB" in col_type
                or "STRING" in col_type
            ):
                text_cols.append(col_name)

        if text_cols:
            schema[table] = text_cols

    return schema


def _fetch_metadata_column_rows(conn: sqlite3.Connection) -> list[tuple[int, dict[str, Any]]]:
    """
    Joined dataset/table/column metadata rows of the dataset / table / column schema.

    Returns tuples of (stable_row_number, row_data). The database has no single
    rowid after the join, so a deterministic sequence number is enough for output.
    """
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT
            o.dataset_id,
            o.name AS dataset_name,
            o.summary AS dataset_summary,
            o.keywords AS dataset_keywords,
            c.table_name,
            t.table_description,
            c.column_name,
            c.column_description,
            c.original_data_type,
            c.sensitive
        FROM _column_metadata c
        JOIN _dataset_overview o
             ON o.dataset_id = c.dataset_id
        LEFT JOIN _table_metadata t
             ON t.dataset_id = c.dataset_id
            AND t.table_name = c.table_name
        ORDER BY o.dataset_id, c.table_name, c.column_name
        """
    )
    return [
        (idx, dict(row))
        for idx, row in enumerate(cursor.fetchall(), start=1)
    ]


def _first_field(row: dict[str, Any], fields: tuple[str, ...]) -> Any:
    return next((row[f] for f in fields if row.get(f) not in (None, "")), "")


class TokenIndex:
    """Inverted index over texts: the entries that contain a word, and how specific the word is."""

    def __init__(self, texts: list[str]):
        self.size = len(texts)
        self.postings: dict[str, set[int]] = defaultdict(set)
        for i, text in enumerate(texts):
            for token in set(word_tokens(text)):
                self.postings[token].add(i)
        self._entries: dict[str, set[int]] = {}

    def word_entries(self, word: str) -> set[int]:
        """
        Entries containing the word or, for words of five or more letters, a longer form of it
        ("education" ~ "educational", see is_word_form); shorter words and acronyms must match a
        whole word, so "UTI" does not match inside "routine".
        """
        if word not in self._entries:
            if len(word) >= 5:
                self._entries[word] = set().union(*(p for t, p in self.postings.items() if is_word_form(t, word)))
            else:
                self._entries[word] = self.postings.get(word, set())
        return self._entries[word]

    def idf(self, word: str) -> float:
        """Specificity of a word: log(entries / entries containing it); 0 for an absent word."""
        n = len(self.word_entries(word))
        return math.log(self.size / n) if n else 0.0

    def keyword_entries(self, keyword: str) -> set[int]:
        """Entries containing every content word of the keyword, in any order, so
        "mother education" matches "Mother's highest level of education"."""
        words = content_words(keyword)
        return set.intersection(*(self.word_entries(w) for w in words)) if words else set()

    def keyword_weight(self, keyword: str) -> float:
        """Mean specificity of the keyword's content words."""
        words = content_words(keyword)
        return sum(self.idf(w) for w in words) / len(words) if words else 0.0


class Catalogue:
    """A metadata database as the two layers the search uses: dataset overviews and columns."""

    def __init__(self, datasets: dict[str, dict[str, str]], columns: list[dict[str, Any]]):
        self.datasets = datasets                    # dataset key -> {"name", "summary", "text"}
        self.dataset_keys = list(datasets)
        self.columns = columns                      # see load_catalogue
        self.dataset_index = TokenIndex([datasets[k]["text"] for k in self.dataset_keys])
        # A column's own name and description; with its table's description when the schema has one
        self.own_index = TokenIndex([c["text"] for c in columns])
        self.column_index = (TokenIndex([f"{c['text']} {c['context']}" for c in columns])
                             if any(c["context"] for c in columns) else self.own_index)
        self.columns_of: dict[str, set[int]] = defaultdict(set)
        for i, column in enumerate(columns):
            self.columns_of[column["dataset_key"]].add(i)

    def summaries(self) -> dict[str, str]:
        """{dataset name: summary}: how the catalogue is organised, for the verifier."""
        return {d["name"]: d["summary"][:SUMMARY_CHARS] for d in self.datasets.values() if d["summary"]}


def load_catalogue(db_path: str) -> Catalogue:
    """Read the dataset overviews and every column description of a metadata DB."""
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        datasets: dict[str, dict[str, str]] = {}
        if DATASET_OVERVIEW_TABLE in tables:
            for row in map(dict, conn.execute(f"SELECT * FROM {sql_identifier(DATASET_OVERVIEW_TABLE)}")):
                datasets[str(_first_field(row, OVERVIEW_KEY_FIELDS))] = {
                    "name": str(_first_field(row, DATASET_NAME_FIELDS)),
                    "summary": str(row.get("summary") or ""),
                    "text": " ".join(str(v) for f, v in row.items() if v and f != "dataset_id"),
                }

        rows: list[tuple[Any, str, dict[str, Any]]] = []
        if CORE_METADATA_TABLES <= tables:
            # Each column with its table description and its dataset
            rows = [(n, str(row.get("table_name") or ""), row) for n, row in _fetch_metadata_column_rows(conn)]
        else:
            for table, text_cols in get_text_columns(conn).items():
                if table == DATASET_OVERVIEW_TABLE:
                    continue
                selects = ", ".join(sql_identifier(c) for c in text_cols)
                for record in conn.execute(f"SELECT rowid, {selects} FROM {sql_identifier(table)}"):
                    rows.append((record[0], table, dict(zip(text_cols, tuple(record)[1:]))))
    finally:
        conn.close()

    own_excluded = NON_DESCRIPTIVE_FIELDS | CONTEXT_FIELDS
    columns = []
    for rowid, table, row in rows:
        key = str(_first_field(row, COLUMN_DATASET_FIELDS))
        columns.append({
            "dataset_key": key,
            "dataset_name": datasets.get(key, {}).get("name") or key,
            "source_table": table,
            "rowid": rowid,
            "row_data": row,
            "text": " ".join(str(v) for f, v in row.items() if v is not None and f.lower() not in own_excluded),
            "context": " ".join(str(v) for f, v in row.items() if v is not None and f.lower() in CONTEXT_FIELDS),
        })
    return Catalogue(datasets, columns)


# ---------------------------------------------------------------------------
# LLM query-plan generation
# ---------------------------------------------------------------------------


def _normalise_query_plan(plan: dict[str, Any], variable: str) -> dict[str, Any]:
    """Defensively normalise the LLM query plan."""
    plan.setdefault("variable", variable)

    plan["record_categories"] = clean_keyword_list(
        plan.get("record_categories", plan.pop("ehr_categories", [])), max_len=3
    )
    plan["category_keywords"] = clean_keyword_list(split_alternatives(plan.get("category_keywords", [])), max_len=8)
    plan["anchor_keywords"] = clean_keyword_list(split_alternatives(plan.get("anchor_keywords", [])), max_len=14)
    plan["modifier_keywords"] = clean_keyword_list(split_alternatives(plan.get("modifier_keywords", [])), max_len=8)
    plan["negative_keywords"] = clean_keyword_list(split_alternatives(plan.get("negative_keywords", [])), max_len=6)

    plan["anchor_keywords"] = remove_generic_anchor_terms(plan["anchor_keywords"])

    if not isinstance(plan.get("is_directly_observable"), bool):
        plan["is_directly_observable"] = True

    if "derivation_note" not in plan:
        plan["derivation_note"] = None

    return plan


def _fallback_query_plan(variable: str, children: list[str]) -> dict[str, Any]:
    """Plan used when the LLM response cannot be parsed: the variable and its children as anchors."""
    return _normalise_query_plan(
        {
            "variable": variable,
            "anchor_keywords": [variable] + normalise_child_terms(children)[:6],
            "is_directly_observable": False,
        },
        variable,
    )


# A slow or failed LLM call must not decide that a variable is unavailable: each call may take up to
# LLM_STEP_TIMEOUT seconds and is tried up to LLM_ATTEMPTS times, each time with a fresh agent
LLM_STEP_TIMEOUT = 600
LLM_ATTEMPTS = 3


def _ask_json(system_prompt: str, message: str) -> dict[str, Any]:
    """The JSON object the LLM replies with; a timeout, error or unparsable reply is retried, the last one raised."""
    for attempt in range(1, LLM_ATTEMPTS + 1):
        agent = ChatAgent(system_message=system_prompt, model=_model, step_timeout=LLM_STEP_TIMEOUT)
        try:
            return extract_json_object(agent.step(message).msgs[0].content.strip())
        except Exception as exc:
            if attempt == LLM_ATTEMPTS:
                raise
            print(f"  LLM call attempt {attempt}/{LLM_ATTEMPTS} failed ({exc}); retrying")


def _generate_query_plan_sync(
    variable: str,
    roles: list[str],
    knowledge_card: str,
    children: list[str] | None = None,
) -> dict[str, Any]:
    children = children or []
    prompt_obj = {
        "variable": variable,
        "roles": roles,
        "knowledge_card": knowledge_card,
        "children": children,
    }

    try:
        plan = _ask_json(_metadata_keyword_system_prompt(), json.dumps(prompt_obj, ensure_ascii=False, indent=2))
        return _normalise_query_plan(plan, variable)
    except Exception as exc:
        print(f"WARNING: No LLM query plan for {variable!r} after {LLM_ATTEMPTS} attempts: {exc}")
        return _fallback_query_plan(variable, children)


async def generate_query_plan(
    variable: str,
    roles: list[str],
    knowledge_card: str,
    children: list[str] | None = None,
) -> dict[str, Any]:
    return await asyncio.to_thread(
        _generate_query_plan_sync,
        variable,
        roles,
        knowledge_card,
        children,
    )


# ---------------------------------------------------------------------------
# Two-stage search
# ---------------------------------------------------------------------------

# Stage 1 keeps this many datasets with a positive overview score
CANDIDATE_DATASETS = 10
# Weights of the plan's keyword groups in a column score, relative to the anchors
GROUP_WEIGHTS = {"anchor": 1.0, "category": 0.5, "modifier": 0.5, "negative": 2.0}


def category_terms(plan: dict[str, Any]) -> list[str]:
    return unique_keywords(plan.get("record_categories", []) + plan.get("category_keywords", []))


# Words a catalogue uses for the column holding the codes of a coded record category (those the query-plan
# prompt gives). The fallback search adds them, so a code column is found even when the plan names no code word.
CODE_COLUMN_TERMS = {
    "diagnosis": ["diagnosis code", "clinical code", "Read code", "ICD", "SNOMED"],
    "consultation": ["clinical code", "event code", "Read code", "SNOMED"],
    "hospitalisation": ["diagnosis code", "procedure code", "ICD", "OPCS"],
    "procedure": ["procedure code", "OPCS"],
    "prescription": ["drug code"],
    "dispensing": ["drug code"],
    "laboratory": ["test code"],
    "microbiology": ["test code"],
}


def code_column_terms(plan: dict[str, Any]) -> list[str]:
    return unique_keywords([t for c in plan.get("record_categories", []) for t in CODE_COLUMN_TERMS.get(c.lower(), [])])


def screen_datasets(catalogue: Catalogue, plan: dict[str, Any], top_n: int = CANDIDATE_DATASETS) -> list[dict[str, Any]]:
    """
    Stage 1: score each dataset overview by the plan's record categories, category keywords and anchors
    (every term the overview contains adds its specificity across overviews, so words that every overview
    shares count for nothing; exclusion terms subtract) and return the top_n datasets with a positive score.
    """
    index = catalogue.dataset_index
    scores: dict[int, float] = defaultdict(float)
    matched: dict[int, list[str]] = defaultdict(list)
    for term in unique_keywords(category_terms(plan) + plan.get("anchor_keywords", [])):
        for i in index.keyword_entries(term):
            scores[i] += index.keyword_weight(term)
            matched[i].append(term)
    for term in plan.get("negative_keywords", []):
        for i in index.keyword_entries(term):
            scores[i] -= index.keyword_weight(term)
    ranked = sorted((i for i in scores if scores[i] > 0), key=lambda i: -scores[i])[:top_n]
    return [
        {
            "dataset_key": catalogue.dataset_keys[i],
            "dataset_name": catalogue.datasets[catalogue.dataset_keys[i]]["name"],
            "dataset_score": round(scores[i], 2),
            "matched_dataset_terms": matched[i],
        }
        for i in ranked
    ]


def search_columns(
    catalogue: Catalogue,
    plan: dict[str, Any],
    candidate_datasets: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """
    Stage 2: rank columns against the plan, inside the candidate datasets ({dataset key: stage-1 result}),
    or inside every dataset when None (the fallback search).

    Each keyword group scores alike (BM25-style term weighting): every word of the group's keywords that a
    column contains adds its specificity, times 1 + log(number of the group's keywords containing it), so a
    word the plan repeats across synonyms counts more than a word of one keyword; a multi-word keyword the
    column contains whole adds its mean specificity on top. A word or keyword found only in the column's
    table description counts CONTEXT_WEIGHT of it. The groups are weighted by GROUP_WEIGHTS; exclusion
    keywords count whole only and subtract. A column is a hit when it contains an anchor word or, inside
    candidate datasets, a category word: a code column of the record category (e.g. "diagnosis code") holds
    the variable as a value, not in its description.
    """
    index, own = catalogue.column_index, catalogue.own_index
    allowed = (None if candidate_datasets is None
               else set().union(*(catalogue.columns_of.get(k, set()) for k in candidate_datasets)))

    def found(entries: set[int], own_entries: set[int]) -> dict[int, float]:
        """{column: 1 when found in its own text, CONTEXT_WEIGHT when only in its table's}"""
        if allowed is not None:
            entries = entries & allowed
        return {i: 1.0 if i in own_entries else CONTEXT_WEIGHT for i in entries}

    info: dict[int, dict[str, dict[str, Any]]] = defaultdict(
        lambda: {g: {"score": 0.0, "whole": [], "words": []} for g in GROUP_WEIGHTS}
    )
    # (group, keywords, whether a match alone makes a column a hit, whether single words count)
    groups = (
        ("anchor", plan.get("anchor_keywords", []), True, True),
        ("category", category_terms(plan), candidate_datasets is not None, True),
        ("modifier", plan.get("modifier_keywords", []), False, True),
        ("negative", plan.get("negative_keywords", []), False, False),
    )
    for group, keywords, creates_hits, word_level in groups:
        weight = GROUP_WEIGHTS[group]
        if word_level:
            repeats = Counter(w for k in keywords for w in content_words(k))
            for word, n in repeats.items():
                word_weight = weight * index.idf(word) * (1 + math.log(n))
                for i, factor in found(index.word_entries(word), own.word_entries(word)).items():
                    if creates_hits or i in info:
                        info[i][group]["score"] += factor * word_weight
                        info[i][group]["words"].append(word)
        for keyword in keywords:
            multi_word = len(content_words(keyword)) > 1
            for i, factor in found(index.keyword_entries(keyword), own.keyword_entries(keyword)).items():
                if creates_hits or i in info:
                    info[i][group]["whole"].append(keyword)
                    if multi_word or not word_level:
                        info[i][group]["score"] += factor * weight * index.keyword_weight(keyword)

    def matched(g: dict[str, Any]) -> list[str]:
        """Whole keywords, then the words of keywords found only in part"""
        whole_words = {w for k in g["whole"] for w in content_words(k)}
        return g["whole"] + [f"{w} (word)" for w in g["words"] if w not in whole_words]

    hits: list[dict[str, Any]] = []
    for i, s in info.items():
        if s["anchor"]["score"] <= 0 and s["category"]["score"] <= 0:
            continue
        column = catalogue.columns[i]
        dataset = (candidate_datasets or {}).get(column["dataset_key"], {})
        score = s["anchor"]["score"] + s["category"]["score"] + s["modifier"]["score"] - s["negative"]["score"]
        hits.append({
            "source_table": column["source_table"],
            "rowid": column["rowid"],
            "row_data": column["row_data"],
            "dataset_id": column["dataset_key"],
            "dataset_name": column["dataset_name"],
            "dataset_score": dataset.get("dataset_score", 0),
            "matched_dataset_terms": dataset.get("matched_dataset_terms", []),
            "global_fallback": candidate_datasets is None,
            "score": round(score, 2),
            "anchor_score": round(s["anchor"]["score"], 2),
            "category_score": round(s["category"]["score"], 2),
            "modifier_score": round(s["modifier"]["score"], 2),
            "negative_score": round(s["negative"]["score"], 2),
            "matched_anchors": matched(s["anchor"]),
            "matched_categories": matched(s["category"]),
            "matched_modifiers": matched(s["modifier"]),
            "matched_negatives": matched(s["negative"]),
        })

    return sorted(hits, key=lambda h: (h["score"], h["anchor_score"], h["dataset_score"]), reverse=True)


def diversify_hits_by_dataset(hits: list[dict[str, Any]], top_k: int) -> list[dict[str, Any]]:
    """
    Keep only the best hit per dataset for output.

    The matcher scores metadata rows, but the user-facing question is usually
    "which datasets can provide this variable?" Repeating five columns from the
    same dataset makes the output look like multiple matches when it is really
    one dataset-level candidate.
    """
    selected: list[dict[str, Any]] = []
    seen_dataset_ids: set[Any] = set()

    for hit in hits:
        dataset_id = hit.get("dataset_id")
        dataset_key = dataset_id if dataset_id not in (None, "") else (
            hit.get("dataset_name"),
            hit.get("source_table"),
        )
        if dataset_key in seen_dataset_ids:
            continue
        seen_dataset_ids.add(dataset_key)
        selected.append(hit)
        if len(selected) >= top_k:
            break

    return selected


# ---------------------------------------------------------------------------
# LLM verification of the top candidates
# ---------------------------------------------------------------------------

# Keyword ranking only proposes candidates; an LLM picks the column that measures the variable, or none.
# It is shown this many distinct candidates: the best CANDIDATES_PER_DATASET_TYPE of each dataset type
# (dataset name without its wave/year digits), taken round by round, then the rest by score, so one type
# with many keyword hits cannot hide the others. Two per type leave room for a mother's and a father's column.
VERIFY_CANDIDATES = 14
CANDIDATES_PER_DATASET_TYPE = 2
# Then up to this many more: the best column of each further item of a dataset type (an anchor its
# columns contain whole), so the inputs of a derivation held in one dataset (e.g. the components of a
# score) each get a place
EXTRA_ITEM_CANDIDATES = 8
# Verdicts that select columns; any other verdict is not_found (the variable is not available)
MATCH_STATUSES = ("direct_match", "derivable")


def _describe_hit(hit: dict[str, Any]) -> str:
    return " | ".join(f"{k}={v}" for k, v in hit["row_data"].items() if v is not None and str(v).strip())


def _description_text(hit: dict[str, Any]) -> str:
    """Lowercased label/description text of a hit (the whole row when it has no such field)."""
    row = hit["row_data"]
    described = [str(v) for k, v in row.items() if v and ("label" in k.lower() or "description" in k.lower())]
    return " ".join(described).lower() or _describe_hit(hit).lower()


def distinct_candidates(hits: list[dict[str, Any]], limit: int, extra: int = 0) -> list[dict[str, Any]]:
    """
    Best hit per distinct column description within a dataset type (dataset name without its
    wave/year digits), so repeated survey waves and numbered variants ("Family member 1..8: income")
    do not crowd the list, while the same description in different datasets stays apart: which
    dataset holds a column decides whose value it is. Each representative records in "series_size"
    how many numbered variants it stands for, so the verifier knows that "Child 1: Date of birth"
    stands for a list of children, not one child. Returns `limit` of them, plus up to `extra` hits
    of items (dataset type and anchor) not among those.
    """
    dataset_type = lambda h: re.sub(r"\d+", "#", str(h.get("dataset_name") or h.get("source_table") or ""))
    variant_key = lambda h: (dataset_type(h), re.sub(r"\d+", "#", _description_text(h)))
    variants: dict[tuple[str, str], set[str]] = {}
    for hit in hits:
        variants.setdefault(variant_key(hit), set()).add(_description_text(hit))
    distinct: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for hit in hits:
        key = variant_key(hit)
        if key in seen:
            continue
        seen.add(key)
        hit["series_size"] = len(variants[key])
        distinct.append(hit)

    # Round by round: the best hit of each dataset type, then the second best, ..., then the rest by score,
    # so a dataset whose best column has only a category match (a code column) still gets a place.
    rank_in_type: dict[int, int] = {}
    per_type: dict[str, int] = {}
    for hit in distinct:
        per_type[dataset_type(hit)] = per_type.get(dataset_type(hit), 0) + 1
        rank_in_type[id(hit)] = per_type[dataset_type(hit)]
    order = sorted(range(len(distinct)), key=lambda i: (
        min(rank_in_type[id(distinct[i])], CANDIDATES_PER_DATASET_TYPE + 1), i))
    chosen = {id(distinct[i]) for i in order[:limit]}

    # Then, by score, the best hit of each item not yet shown: a dataset type and the first anchor the
    # hit contains whole (matched_anchors lists whole anchors before single " (word)" matches)
    item = lambda h: next(((dataset_type(h), a) for a in h.get("matched_anchors", [])
                           if not a.endswith(" (word)")), None)
    shown = {item(h) for h in distinct if id(h) in chosen}
    for hit in distinct:
        if len(chosen) >= limit + extra:
            break
        if id(hit) not in chosen and item(hit) and item(hit) not in shown:
            shown.add(item(hit))
            chosen.add(id(hit))
    return [h for h in distinct if id(h) in chosen]  # keep score order


def _candidate_text(hit: dict[str, Any], dataset_summaries: dict[str, str]) -> str:
    """A candidate as the verifier sees it: its fields, what its dataset is, and whether it is a numbered list."""
    row = hit["row_data"]
    dataset = dataset_summaries.get(str(hit.get("dataset_name", ""))) if "dataset_summary" not in row else None
    n = hit.get("series_size", 1)
    return (_describe_hit(hit)
            + (f" | dataset: {dataset}" if dataset else "")
            + (f" | one of {n} numbered columns of this form (the same item for entries 1..{n})" if n > 1 else ""))


def _verify_candidates_sync(
    variable: str,
    knowledge_card: str,
    children: list[str],
    candidates: list[dict[str, Any]],
    dataset_summaries: dict[str, str],
    study_subject: str = "",
) -> dict[str, Any]:
    listing = "\n".join(
        f"{i}. {_candidate_text(h, dataset_summaries)}" for i, h in enumerate(candidates, start=1)
    ) or "(none)"
    catalogue = "\n".join(f"- {name}: {summary}" for name, summary in dataset_summaries.items()) or "(not described)"
    return _ask_json(
        _metadata_verification_prompt(),
        f"Study subject: {study_subject or 'not given'}\n\n"
        f"Variable: {variable}\nKnowledge card: {knowledge_card}\nChildren: {children or 'none'}\n\n"
        f"Datasets in this catalogue:\n{catalogue}\n\nCandidate columns:\n{listing}"
    )


def _as_choices(entry: dict[str, Any]) -> list[Any]:
    """Candidate numbers of one verdict entry ("choices" list, or a single "choice")."""
    raw = entry.get("choices", entry.get("choice"))
    return raw if isinstance(raw, list) else [raw]


def verdict_choices(verdict: dict[str, Any], n_candidates: int) -> list[int]:
    """Valid 1-based candidate numbers from a verification verdict: the columns of every covered
    person ("persons"), or a top-level "choices" / "choice" field."""
    if isinstance(verdict.get("persons"), list):
        raw = [c for p in verdict["persons"] if isinstance(p, dict) for c in _as_choices(p)]
    else:
        raw = _as_choices(verdict)
    return list(dict.fromkeys(c for c in raw if isinstance(c, int) and 1 <= c <= n_candidates))


def missing_persons(verdict: dict[str, Any]) -> list[str]:
    """Covered persons for whom the verdict found no column."""
    return [
        str(p.get("person", "")) for p in verdict.get("persons", []) or []
        if isinstance(p, dict) and not any(isinstance(c, int) for c in _as_choices(p))
    ]


# Identifying fields of a matched column, across the supported metadata schemas
COLUMN_ID_FIELDS = ("dataset_name", "dataset", "table_name", "column_name", "variable_name",
                    "column_label", "column_description", "description")


def _column_key(column: dict[str, Any]) -> tuple[Any, Any, Any]:
    return (column.get("dataset_name") or column.get("dataset"), column.get("table_name"),
            column.get("column_name") or column.get("variable_name"))


def names_variable(column: dict[str, Any], anchors: list[str]) -> bool:
    """Whether a column's name or description contains one of the variable's anchor keywords whole."""
    index = TokenIndex([" ".join(str(column.get(k) or "") for k in COLUMN_ID_FIELDS[2:])])
    return any(index.keyword_entries(a) for a in anchors)


def drop_column_duplicates(
    variables: list[str],
    columns: dict[str, list[dict[str, Any]]],
    statuses: dict[str, str] | None = None,
    anchors: dict[str, list[str]] | None = None,
) -> tuple[list[str], dict[str, str]]:
    """
    Drop a variable whose matched columns are all among the columns of another kept variable: in
    the data it adds nothing (e.g. one parent's education when the parental variable already uses
    both parents' columns). Only a directly matched variable can cover another: the columns of a
    derivable variable are the inputs of a computation (small for gestational age from gestational
    age and birth weight). Only columns that name the variable (contain one of its anchor keywords,
    given in anchors) count: a column that does not, such as the code column of consultations, holds
    the variable as one of the codes it records, so variables coded in the same column are not
    duplicates. Variables without columns are kept. Returns the kept variables in their original order
    and {dropped variable: variable whose columns cover it}.
    """
    statuses, anchors = statuses or {}, anchors or {}
    col_sets = {v: {_column_key(c) for c in columns.get(v, []) if v not in anchors or names_variable(c, anchors[v])}
                for v in variables}
    kept: list[str] = []
    dropped: dict[str, str] = {}
    for v in sorted(variables, key=lambda v: -len(col_sets[v])):  # stable: larger column sets first
        cover = next((k for k in kept if statuses.get(k, "direct_match") == "direct_match"
                      and col_sets[v] and col_sets[v] <= col_sets[k]), None)
        if cover:
            dropped[v] = cover
        else:
            kept.append(v)
    return [v for v in variables if v not in dropped], dropped


def selected_columns(result: dict[str, Any]) -> list[dict[str, Any]]:
    """The columns a match result selected for its variable (several for a group-of-persons variable)."""
    return [
        {k: hit["row_data"][k] for k in COLUMN_ID_FIELDS if hit["row_data"].get(k) not in (None, "")}
        for hit in result.get("selected", [])
    ]


# ---------------------------------------------------------------------------
# Per-variable async task
# ---------------------------------------------------------------------------


async def process_node(
    node: dict[str, Any],
    catalogue: Catalogue,
    top_k: int,
    candidate_dataset_count: int,
    study_subject: str = "",
) -> dict[str, Any]:
    """Generate the query plan, search the catalogue in two stages and verify the candidates for one variable."""
    variable = str(node.get("variable", "")).strip()
    roles_list = node.get("roles", []) or []
    roles = ", ".join(str(r) for r in roles_list)
    knowledge_card = str(node.get("knowledge_card", ""))
    children = node.get("children", []) or []

    if not variable:
        return {
            "variable": "",
            "roles": roles,
            "status": "not_found",
            "plan": {},
            "hits": [],
            "rows": [],
        }

    plan = await generate_query_plan(
        variable=variable,
        roles=roles_list,
        knowledge_card=knowledge_card,
        children=children,
    )

    print(f"\n[{variable}]")
    print(f"  categories: {plan.get('record_categories', [])}")
    print(f"  anchor_keywords: {plan.get('anchor_keywords', [])}")
    print(f"  directly_observable: {plan.get('is_directly_observable')}")

    # Stage 1: candidate datasets; stage 2: their columns. Without candidate datasets every dataset is searched.
    candidate_datasets = {d["dataset_key"]: d for d in screen_datasets(catalogue, plan, candidate_dataset_count)}
    if candidate_datasets:
        print(f"  candidate datasets: {[d['dataset_name'] for d in candidate_datasets.values()]}")
    hits = await asyncio.to_thread(search_columns, catalogue, plan, candidate_datasets or None)
    searched_all = not candidate_datasets

    # The verifier picks the measuring columns (one set per person the variable covers) or rejects them all.
    # When no column, or not every person, is found, every dataset is searched once more (fallback search) with
    # the terms it suggests, the plan's anchors and the code-column words; columns already found are kept.
    status = "not_found"   # an unverified keyword candidate does not count as found
    selected: list[dict[str, Any]] = []
    found_before: tuple[list[dict[str, Any]], str] | None = None
    row_key = lambda h: (h.get("source_table"), h.get("rowid"))
    summaries = catalogue.summaries()
    for attempt in range(2):
        candidates = distinct_candidates(hits, VERIFY_CANDIDATES, EXTRA_ITEM_CANDIDATES)
        try:
            verdict = await asyncio.to_thread(
                _verify_candidates_sync, variable, knowledge_card, children, candidates, summaries, study_subject,
            )
        except Exception as exc:
            print(f"  verification failed after {LLM_ATTEMPTS} attempts ({exc}); status stays {status}")
            break
        choices, verdict_status = verdict_choices(verdict, len(candidates)), verdict.get("status")
        missing = missing_persons(verdict)
        fallback_terms = unique_keywords(
            clean_keyword_list(split_alternatives(verdict.get("search_terms", [])), max_len=8)
            + ([] if searched_all else plan.get("anchor_keywords", []))
            + code_column_terms(plan)
        )
        if choices and verdict_status not in MATCH_STATUSES:
            # Columns found for some covered persons are a partial match, whatever status the verdict
            # states; the persons still missing are searched for below
            verdict_status = "derivable"
        if verdict_status in MATCH_STATUSES and choices:
            selected = [candidates[c - 1] for c in choices]
            status = verdict_status
            print(f"  verified: {status} ({len(selected)} column(s)) — {verdict.get('reason', '')}")
            if found_before and {row_key(s) for s in selected} <= {row_key(s) for s in found_before[0]}:
                # The fallback search added no column; the first judgement of these columns stands
                selected, status = found_before
                print(f"  no further column; keeping the earlier selection as {status}")
            if not missing or attempt > 0 or not fallback_terms:
                hits = selected + [h for h in hits if row_key(h) not in {row_key(s) for s in selected}]
                break
            found_before = (selected, status)
            print(f"  no column yet for {missing}; searching all datasets with: {fallback_terms}")
            new_hits = await asyncio.to_thread(search_columns, catalogue, {**plan, "anchor_keywords": fallback_terms})
            hits = selected + [h for h in new_hits if row_key(h) not in {row_key(s) for s in selected}]
            continue
        if found_before:
            # The fallback search found nothing better; keep what the first verification selected
            selected, status = found_before
            hits = list(selected)
            print("  fallback search found no further column; keeping the earlier selection")
            break
        selected = []
        hits, status = [], "not_found"
        print(f"  verified: not_found — {verdict.get('reason', '')}")
        if attempt > 0 or not fallback_terms:
            break
        print(f"  searching all datasets with: {fallback_terms}")
        hits = await asyncio.to_thread(search_columns, catalogue, {**plan, "anchor_keywords": fallback_terms})

    print(f"  hits: {len(hits)}")
    print(f"  status: {status}")

    rows: list[dict[str, Any]] = []

    base_row = {
        "variable": variable,
        "roles": roles,
        "match_status": status,
        "record_categories": "; ".join(plan.get("record_categories", [])),
        "category_keywords": "; ".join(plan.get("category_keywords", [])),
        "anchor_keywords": "; ".join(plan.get("anchor_keywords", [])),
        "modifier_keywords": "; ".join(plan.get("modifier_keywords", [])),
        "negative_keywords": "; ".join(plan.get("negative_keywords", [])),
        "is_directly_observable": plan.get("is_directly_observable"),
        "derivation_note": plan.get("derivation_note"),
    }

    if not hits:
        rows.append(
            {
                **base_row,
                "rank": 1,
                "score": 0,
                "anchor_score": 0,
                "category_score": 0,
                "modifier_score": 0,
                "negative_score": 0,
                "matched_anchors": "",
                "matched_categories": "",
                "matched_modifiers": "",
                "matched_negatives": "",
                "dataset_id": "",
                "dataset_name": "",
                "dataset_score": 0,
                "matched_dataset_terms": "",
                "global_fallback": False,
                "source_table": "",
                "rowid": "",
                "row_preview": "NO MATCH",
                "selected": False,
            }
        )
    else:
        # Every selected column is shown (several may share a dataset), then one hit per other dataset
        rest = [h for h in hits if all(h is not s for s in selected)]
        display_hits = selected + diversify_hits_by_dataset(rest, max(top_k - len(selected), 0))

        for rank, hit in enumerate(display_hits, start=1):
            row_preview = " | ".join(
                f"{k}={v}" for k, v in hit["row_data"].items() if v is not None and str(v).strip()
            )

            rows.append(
                {
                    **base_row,
                    "rank": rank,
                    "score": hit["score"],
                    "anchor_score": hit["anchor_score"],
                    "category_score": hit["category_score"],
                    "modifier_score": hit["modifier_score"],
                    "negative_score": hit["negative_score"],
                    "matched_anchors": "; ".join(hit["matched_anchors"]),
                    "matched_categories": "; ".join(hit["matched_categories"]),
                    "matched_modifiers": "; ".join(hit["matched_modifiers"]),
                    "matched_negatives": "; ".join(hit["matched_negatives"]),
                    "dataset_id": hit.get("dataset_id", ""),
                    "dataset_name": hit.get("dataset_name", ""),
                    "dataset_score": hit.get("dataset_score", 0),
                    "matched_dataset_terms": "; ".join(hit.get("matched_dataset_terms", [])),
                    "global_fallback": hit.get("global_fallback", False),
                    "source_table": hit["source_table"],
                    "rowid": hit["rowid"],
                    "row_preview": row_preview[:800],
                    "selected": status != "not_found" and any(hit is s for s in selected),
                }
            )

    return {
        "variable": variable,
        "roles": roles,
        "status": status,
        "plan": plan,
        "hits": hits,
        "selected": selected if status != "not_found" else [],
        "rows": rows,
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


MATCH_CSV_FIELDNAMES = [
    "variable",
    "roles",
    "match_status",
    "record_categories",
    "category_keywords",
    "anchor_keywords",
    "modifier_keywords",
    "negative_keywords",
    "is_directly_observable",
    "derivation_note",
    "rank",
    "score",
    "anchor_score",
    "category_score",
    "modifier_score",
    "negative_score",
    "matched_anchors",
    "matched_categories",
    "matched_modifiers",
    "matched_negatives",
    "dataset_id",
    "dataset_name",
    "dataset_score",
    "matched_dataset_terms",
    "global_fallback",
    "source_table",
    "rowid",
    "row_preview",
    "selected",
]


async def match_variables(
    dag_nodes: list[dict[str, Any]],
    db_path: str,
    top_k: int = 5,
    candidate_dataset_count: int = CANDIDATE_DATASETS,
    concurrency: int = 4,
    study_subject: str = "",
) -> list[dict[str, Any]]:
    """
    Match DAG variable nodes against the metadata DB. study_subject (the PECO population) tells
    the verifier whose value a column must hold, e.g. a child's mother rather than an adult's.

    Returns one result per node: {"variable", "roles", "status", "plan", "hits", "selected", "rows"},
    where status is direct_match / derivable / not_found.
    """
    db_path = Path(db_path)
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")

    catalogue = await asyncio.to_thread(load_catalogue, str(db_path))
    if not catalogue.columns:
        raise ValueError(f"No column metadata found in the database {db_path}. Is it populated?")

    print(f"Metadata catalogue: {len(catalogue.datasets)} dataset overviews, {len(catalogue.columns)} columns")
    print(f"Processing {len(dag_nodes)} variables...\n")

    semaphore = asyncio.Semaphore(concurrency)

    async def guarded_process(node: dict[str, Any]) -> dict[str, Any]:
        async with semaphore:
            return await process_node(
                node=node,
                catalogue=catalogue,
                top_k=top_k,
                candidate_dataset_count=candidate_dataset_count,
                study_subject=study_subject,
            )

    return list(await asyncio.gather(*(guarded_process(node) for node in dag_nodes)))


def write_match_csv(results: list[dict[str, Any]], out_path: str | Path) -> None:
    rows_out: list[dict[str, Any]] = []
    for result in results:
        rows_out.extend(result["rows"])

    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=MATCH_CSV_FIELDNAMES)
        writer.writeheader()
        writer.writerows(rows_out)
    print(f"\nResults written to {out_path}")


def write_query_plans(results: list[dict[str, Any]], plan_out_path: str | Path) -> None:
    plan_out_path = Path(plan_out_path)
    plan_out_path.parent.mkdir(parents=True, exist_ok=True)
    plan_records = [
        {
            "variable": r["variable"],
            "roles": r["roles"],
            "match_status": r["status"],
            "query_plan": r["plan"],
        }
        for r in results
    ]
    with open(plan_out_path, "w", encoding="utf-8") as f:
        json.dump(plan_records, f, indent=2, ensure_ascii=False)
    print(f"Query plans written to {plan_out_path}")


def print_match_summary(results: list[dict[str, Any]]) -> None:
    total = len(results)
    status_counts: dict[str, int] = {}
    for result in results:
        status_counts[result["status"]] = status_counts.get(result["status"], 0) + 1

    n_found = sum(status_counts.get(s, 0) for s in MATCH_STATUSES)
    n_not_found = status_counts.get("not_found", 0)

    print(f"\n{'=' * 70}")
    print("SUMMARY")
    print(f"{'=' * 70}")
    print(f"Total variables : {total}")
    print(f"Found (total)   : {n_found}  "
          f"[direct={status_counts.get('direct_match', 0)}, "
          f"derivable={status_counts.get('derivable', 0)}]")
    print(f"Not found       : {n_not_found}")

    by_status = {s: [] for s in [*MATCH_STATUSES, "not_found"]}
    for r in results:
        by_status.setdefault(r["status"], []).append(r)

    if by_status["not_found"]:
        print("\nNOT FOUND VARIABLES (not available in the DB)")
        for item in by_status["not_found"]:
            print(f"  - {item['variable']} [{item['roles']}]")

    if by_status["derivable"]:
        print("\nDERIVABLE VARIABLES (found in DB; must be computed from raw records)")
        for item in by_status["derivable"]:
            note = item["plan"].get("derivation_note") or ""
            print(f"  - {item['variable']} [{item['roles']}]  → {note}")


async def _run(args: argparse.Namespace) -> None:
    dag_path = Path(args.dag)
    if not dag_path.exists():
        raise FileNotFoundError(f"DAG JSON not found: {dag_path}")

    with open(dag_path, encoding="utf-8") as f:
        dag_nodes = json.load(f)

    if not isinstance(dag_nodes, list):
        raise ValueError("DAG JSON must be a list of variable nodes.")

    results = await match_variables(
        dag_nodes,
        db_path=args.db,
        top_k=args.top_k,
        candidate_dataset_count=args.candidate_datasets,
        concurrency=args.concurrency,
    )

    write_match_csv(results, args.out)
    if args.plan_out:
        write_query_plans(results, args.plan_out)
    print_match_summary(results)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Match DAG variables to a metadata DB using structured LLM query plans."
    )

    parser.add_argument(
        "--dag",
        default="",
        help="Path to the DAG JSON file.",
    )
    parser.add_argument(
        "--db",
        default="",
        help="Path to database.",
    )
    parser.add_argument(
        "--out",
        default="",
        help="Output CSV path.",
    )
    parser.add_argument(
        "--plan-out",
        default="",
        help="Optional JSON output path for LLM query plans. Use empty string to disable.",
    )
    parser.add_argument(
        "--top-k",
        type=int,
        default=5,
        help="Maximum candidate rows to keep per variable.",
    )
    parser.add_argument(
        "--candidate-datasets",
        type=int,
        default=CANDIDATE_DATASETS,
        help="Number of dataset-overview candidates to keep before table/column search.",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=4,
        help="Number of variables to process in parallel.",
    )

    args = parser.parse_args()

    if args.plan_out == "":
        args.plan_out = None

    asyncio.run(_run(args))


if __name__ == "__main__":
    main()
