import json
import io
import os
import re
import csv
import threading
import time
import multiprocessing as mp
from collections import deque
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
import requests
import pandas as pd
from dotenv import load_dotenv
from utils import *

load_dotenv(dotenv_path=os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))
from bs4 import BeautifulSoup
import xml.etree.ElementTree as ET
from camel.toolkits import FunctionTool, SearchToolkit, HumanToolkit, FileToolkit, BrowserToolkit
from camel.logger import get_logger
from pydantic import BaseModel, Field
from typing import List, Dict, Any, Optional, Set, Tuple, Union, cast
from camel.loaders import Firecrawl

logger = get_logger(__name__)


class _RateLimiter:
    """Thread-safe sliding-window rate limiter: at most `max_calls` per `period` seconds, shared by
    every caller holding the same instance. Pass `calls`/`lock` as multiprocessing.Manager() proxies
    to share one budget across processes; a plain deque + threading.Lock only caps a single process."""

    def __init__(self, max_calls: int, period: float = 60.0, calls=None, lock=None):
        self.max_calls = max_calls
        self.period = period
        self._calls = calls if calls is not None else deque()
        self._lock = lock if lock is not None else threading.Lock()

    def acquire(self):
        while True:
            with self._lock:
                now = time.monotonic()
                while len(self._calls) and now - self._calls[0] >= self.period:
                    del self._calls[0]
                if len(self._calls) < self.max_calls:
                    self._calls.append(now)
                    return
                wait = self.period - (now - self._calls[0])
            time.sleep(max(wait, 0.05))


# Keeps concurrent get_fulltext() workers under Firecrawl's per-minute cap (override: FIRECRAWL_MAX_REQ_PER_MIN)
_firecrawl_rate_limiter = _RateLimiter(
    max_calls=int(os.getenv("FIRECRAWL_MAX_REQ_PER_MIN", "10")), period=60.0
)

class MeshQueryTool:
    """
    Enhanced PubMed MeSH query builder for PECO search.

    Logic:
      1. MeSH Terms:
         - IF standard_mesh_term exists (list): add each as "Term"[Mesh] to catch indexed papers.
      2. tiab Keywords:
         - Use the `terms` list (main standardized term + synonyms) as "Term"[tiab] to catch
           unindexed papers and ensure broad recall.
         - Falls back to `raw_term` if `terms` is not present (backward compatibility).
      3. Structure:
         - (Population OR ...) AND (Exposure OR ...) AND (Outcome OR ...) AND (Comparison OR ...)
         - Within each PECO element, group_id controls AND vs OR between distinct concepts.
         - Outcome is always OR regardless of group_ids.
    """

    def __init__(
            self,
            *,
            mesh_field: str = "Mesh",
            entry_terms_delimiter: str = ";",
            allow_comma_fallback: bool = True,
    ) -> None:
        self.mesh_field = mesh_field
        self.entry_terms_delimiter = entry_terms_delimiter
        self.allow_comma_fallback = allow_comma_fallback

    # -------------------- Public API --------------------

    def build_query(
            self,
            peco_input: str,
    ) -> str:
        """
        Builds a comprehensive PECO search query.
        """
        query_parts = []
        data = self._parse_agent_input(peco_input)

        population = self._ensure_list(data.get("population"))
        exposure = self._ensure_list(data.get("exposure"))
        comparison = self._ensure_list(data.get("comparison"))
        outcome = self._ensure_list(data.get("outcome"))

        # peco_operators (default OR) per element: a string "OR"/"AND" (flat mode), or
        # {"within_group": "OR", "between_groups": "AND"} (group_id mode)
        peco_ops = data.get("peco_operators", {}) or {}

        def _op(value):
            value = str(value).strip().upper()
            return value if value in ("AND", "OR") else "OR"

        def _resolve_ops(key):
            val = peco_ops.get(key, "OR")
            if isinstance(val, dict):
                within  = _op(val.get("within_group",   "OR"))
                between = _op(val.get("between_groups", "AND"))
            else:
                within = between = _op(val)
            return within, between

        pop_within,  pop_between  = _resolve_ops("population")
        int_within,  int_between  = _resolve_ops("exposure")
        comp_within, comp_between = _resolve_ops("comparison")
        out_within,  out_between  = _resolve_ops("outcome")

        if population:
            query_parts.append(self._group_block_nested(population, pop_within, pop_between))

        if exposure:
            query_parts.append(self._group_block_nested(exposure, int_within, int_between))

        if comparison:
            query_parts.append(self._group_block_nested(comparison, comp_within, comp_between))

        if outcome:
            query_parts.append(self._group_block_nested(outcome, out_within, out_between))

        # An element whose items carry no terms yields an empty block
        query_parts = [part for part in query_parts if part]

        if not query_parts:
            raise ValueError("At least one PECO element (Population, Exposure, or Outcome) must be provided.")

        # Combine P AND I AND O
        full_query = " AND ".join(query_parts)

        return full_query
    

    def refine_query(
            self,
            query: str,
            max_results: int = 10,
            date_range: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Refine query by extracting MeSH terms and keywords from initial search results.

        Args:
            query: Initial PubMed query string
            max_results: Number of papers to analyze for term extraction
            date_range: Optional publication date filter with 'from' and 'to' (YYYY/MM/DD)

        Returns:
            Dictionary with:
                - mesh_terms: List of unique MeSH terms found
                - keywords: List of unique keywords found
                - mesh_term_counts: Dict of MeSH term -> count
                - keyword_counts: Dict of keyword -> count
                - refined_query: Suggested refined query with top terms
        """
        pubmed = PubMedToolkit()
        searched_papers = pubmed.search_ids(
            query,
            max_results=max_results,
            sort="relevance",
            date_range=date_range,
            publication_type=None,
        )

        print(query)
        all_mesh_terms: List[str] = []
        all_keywords: List[str] = []

        for paper_id in searched_papers:
            key_words, major_mesh, all_mesh = get_terms(paper_id)
            all_mesh_terms.extend(all_mesh)
            all_keywords.extend(key_words)

        mesh_term_counts: Dict[str, int] = {}
        for term in all_mesh_terms:
            term_lower = term.lower()
            mesh_term_counts[term_lower] = mesh_term_counts.get(term_lower, 0) + 1

        keyword_counts: Dict[str, int] = {}
        for kw in all_keywords:
            kw_lower = kw.lower()
            keyword_counts[kw_lower] = keyword_counts.get(kw_lower, 0) + 1

        return {
            "mesh_term_counts": mesh_term_counts,
            "keyword_counts": keyword_counts,
        }

    # -------------------- Core construction --------------------

    def _parse_agent_input(self, input_data: Union[str, Dict]) -> Dict:
        """
        Safely converts the Agent's output (String or Dict) into a Python Dict.
        """
        if isinstance(input_data, dict):
            return input_data

        if isinstance(input_data, str):
            clean_str = input_data.strip()
            # Agents often wrap output in markdown code fences
            if clean_str.startswith("```json"):
                clean_str = clean_str.replace("```json", "").replace("```", "")
            elif clean_str.startswith("```"):
                clean_str = clean_str.replace("```", "")

            try:
                return json.loads(clean_str.strip())
            except json.JSONDecodeError:
                print(f"DEBUG: Failed to parse JSON input: {clean_str[:50]}...")
                return {}

        return {}

    def _ensure_list(self, data: Any) -> List[Dict]:
        """Ensures the PECO element data is a list of dicts."""
        if isinstance(data, list):
            return data
        return []

    def _group_block(self, concepts: List[Dict[str, Any]], operator: str = "OR") -> str:
        """Join multiple concepts within a PECO element using the given operator (OR or AND)."""
        blocks = [self._concept_block(c) for c in concepts]
        blocks = [b for b in blocks if b]
        if not blocks:
            return ""
        if len(blocks) == 1:
            return blocks[0]
        sep = f" {operator} "
        return "(" + sep.join(blocks) + ")"

    def _group_block_nested(
        self,
        concepts: List[Dict[str, Any]],
        within_op: str = "OR",
        between_op: str = "OR",
    ) -> str:
        """
        Build a PECO block that supports group_id-based nesting.

        Items sharing the same group_id are joined with within_op;
        distinct groups are then joined with between_op.

        If no item has a group_id, falls back to _group_block with within_op.
        """
        has_groups = any(c.get("group_id") is not None for c in concepts)
        if not has_groups:
            return self._group_block(concepts, within_op)

        # Partition by group_id; preserve insertion order
        groups: Dict[Any, List[Dict[str, Any]]] = {}
        for c in concepts:
            gid = c.get("group_id", "__ungrouped__")
            groups.setdefault(gid, []).append(c)

        group_blocks = []
        for gid, members in groups.items():
            block = self._group_block(members, within_op)
            if block:
                group_blocks.append(block)

        if not group_blocks:
            return ""
        if len(group_blocks) == 1:
            return group_blocks[0]
        sep = f" {between_op} "
        return "(" + sep.join(group_blocks) + ")"

    def _concept_block(self, concept: Dict[str, Any]) -> str:
        terms: List[str] = []

        # MeSH terms. PubMed quoting rules:
        #   - "/" is an operator (heading/subheading): never quote across a slash
        #   - quote the heading only when it contains a comma (a comma breaks the parser)
        #   - chained subheadings (term/sub1/sub2) are split into separate terms
        std_mesh = concept.get("standard_mesh_term") or concept.get("standard_mesh_terms")
        if std_mesh:
            mesh_list = self._parse_entry_terms(std_mesh)
            for mesh_term in mesh_list:
                if not (mesh_term and mesh_term.strip()):
                    continue
                parts = [p.strip() for p in mesh_term.split("/")]
                heading = parts[0]
                subheadings = parts[1:]
                quoted_heading = f'"{heading}"' if "," in heading else heading
                if not subheadings:
                    terms.append(f"{quoted_heading}[{self.mesh_field}]")
                else:
                    for sub in subheadings:
                        terms.append(f"{quoted_heading}/{sub}[{self.mesh_field}]")

        # tiab keywords: the `terms` list (main term + synonyms), falling back to `raw_term`.
        # Multi-word phrases are quoted for [tiab] phrase searching.
        keywords = concept.get("terms") or concept.get("term") or concept.get("raw_term") or concept.get("raw_terms")
        if keywords:
            kw_list = self._parse_entry_terms(keywords)
            for kw in kw_list:
                kw = (kw or "").strip()
                if not kw:
                    continue
                if " " in kw:
                    terms.append(f"\"{kw}\"[tiab]")
                else:
                    terms.append(f"{kw}[tiab]")

        unique_terms = self._dedupe_preserve_order(terms)

        if not unique_terms:
            return ""

        return "(" + " OR ".join(unique_terms) + ")"

    # -------------------- Parsing Helpers --------------------

    def _parse_entry_terms(self, raw: Any) -> List[str]:
        if not raw:
            return []

        # List input (agent JSON arrays)
        if isinstance(raw, list):
            return [str(item).strip() for item in raw if item and str(item).strip()]

        s = str(raw).strip()
        if not s:
            return []

        # 1. Delimiter split (e.g. semicolon)
        if self.entry_terms_delimiter in s:
            terms = [t.strip() for t in s.split(self.entry_terms_delimiter) if t.strip()]
            return terms

        # 2. CSV parsing (handles quoted strings like "Falls, Accidental")
        csv_terms = self._try_parse_csv_line(s)
        if csv_terms:
            return csv_terms

        # 3. Fallback comma split (only if allowed and no quotes detected)
        if self.allow_comma_fallback and "," in s and '"' not in s:
            terms = [t.strip() for t in s.split(",") if t.strip()]
            return terms

        return [s]

    @staticmethod
    def _try_parse_csv_line(s: str) -> List[str]:
        if '"' not in s and "," not in s:
            return []
        try:
            reader = csv.reader(io.StringIO(s), skipinitialspace=True)
            row = next(reader, [])
            return [c.strip() for c in row if c and c.strip()]
        except Exception:
            return []

    @staticmethod
    def _dedupe_preserve_order(items: List[str]) -> List[str]:
        seen = set()
        out = []
        for it in items:
            key = it.lower().strip()
            if key and key not in seen:
                seen.add(key)
                out.append(it.strip())
        return out

def save_search_results(results_json: str, cols: List[str], filename: str = "literature_search.csv") -> str:
    """
    Saves the list of papers to a CSV file.
    Args:
        results_json: A JSON string or list of dicts containing the papers.
        cols: columns in the saved file
        filename: Name of the file to save (default: literature_search.csv).
    """
    if cols is None:
        cols = []
    try:
        if isinstance(results_json, str):
            data = json.loads(results_json)
        else:
            data = results_json

        df = pd.DataFrame(data)
        df.to_csv(filename, index=False)
        return f"Successfully saved {len(df)} papers to {filename}."
    except Exception as e:
        return f"Error saving file: {str(e)}"


def get_terms(paper_id: Union[str, int]) -> List[str]:
    r"""Get the MeSH terms of a specific biomedical paper from MEDLINE/
    PubMed.

    Args:
        paper_id (Union[str, int]): PubMed ID of the paper.

    Returns:
        List[str]: A list of MeSH terms.
    """
    params: Dict[str, Union[str, int]] = {
        "db": "pubmed",
        "id": str(paper_id),
        "retmode": "xml",
        "api_key": os.environ.get("PUBMED_API_KEY")
    }
    BASE_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"

    try:
        response = requests.get(
            f"{BASE_URL}/efetch.fcgi", params=params
        )
        response.raise_for_status()
        try:
            root = ET.fromstring(response.content)
            keywords = root.findall(".//KeywordList/Keyword")
            keyword_list = [kw.text for kw in keywords if kw.text]
            
            all_mesh_list = []
            major_mesh_list = []

            # Extract MeSH terms from MeshHeadingList/MeshHeading/DescriptorName
            mesh_tree = root.findall('.//MeshHeadingList')
            for mesh_info in mesh_tree:
                for i in mesh_info:

                    full_mesh = ''
                    major_mesh = ''
                    
                    for m in i:

                        if m.tag=='DescriptorName':
                            descriptor=m.text
                            qualifier = ''
                            full_mesh+=descriptor
                            full_mesh += ''
                            full_mesh+=qualifier

                            major_mesh+=descriptor

                            major_mesh += ''
                            if m.attrib['MajorTopicYN'] == 'Y':
                                major_mesh +='*'
                            major_mesh+=qualifier

                        elif m.tag=='QualifierName':
                            descriptor=''
                            qualifier = m.text

                            full_mesh+=descriptor
                            full_mesh += '/'
                            full_mesh+=qualifier

                            if m.attrib['MajorTopicYN'] == 'Y':

                                major_mesh+=descriptor
                                major_mesh += '/'
                                major_mesh+=qualifier
                                major_mesh+='*'

                    all_mesh_list.append(full_mesh)
                    major_mesh_list.append(major_mesh)

            # Keep only major topics (marked with *)
            major_mesh_list = [value for value in major_mesh_list if '*' in value]
            return keyword_list, major_mesh_list, all_mesh_list

        except ET.ParseError:
            return [], [], []
    except requests.exceptions.RequestException as e:
        logger.error(
            f"Failed to retrieve MeSH terms and keywords for ID {paper_id}: {redact_secrets(e)}"
        )
        return [], [], []


class PubMedToolkit:
    r"""A toolkit for interacting with PubMed's E-utilities API to access
    MEDLINE data.

    This toolkit provides functionality to search and retrieve papers from the
    PubMed database, including abstracts, citations, and other metadata.

    Args:
        timeout (Optional[float]): The timeout for API requests in seconds.
            (default: :obj:`None`)
    """

    def __init__(self, timeout: Optional[float] = None) -> None:
        r"""Initializes the PubMedToolkit."""
        self.timeout = timeout
        self.DEFAULT_PUBMED_API_KEY = os.environ.get('PUBMED_API_KEY')
        self.BASE_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
        self.session = requests.Session()

    def _make_request(
        self,
        endpoint: str,
        params: Dict[str, Union[str, int]],
        retries: int = 3,
    ) -> Optional[Dict[str, Any]]:
        r"""Makes a request to the PubMed/MEDLINE API with error handling and
        retries.

        Args:
            endpoint (str): The API endpoint to call.
            params (Dict[str, Union[str, int]]): Query parameters.
            retries (int, optional): Number of retry attempts.
                (default: :obj:`3`)

        Returns:
            Optional[Dict[str, Any]]: JSON response if successful, else None.
        """
        url = f"{self.BASE_URL}/{endpoint}"
        request_params = cast(Dict[str, Union[str, int]], params)
        headers = {
            'User-Agent': 'Mozilla/5.0',
        }

        # Use POST when query string would exceed safe URL length (~2000 chars).
        # PubMed E-utilities fully support POST for all endpoints.
        use_post = len(str(request_params.get("term", ""))) > 2000

        for attempt in range(retries):
            try:
                if use_post:
                    response = self.session.post(
                        url, data=request_params, timeout=self.timeout, headers=headers
                    )
                else:
                    response = self.session.get(
                        url, params=request_params, timeout=self.timeout, headers=headers
                    )
                response.raise_for_status()

                if not response.text:
                    logger.warning(
                        f"Empty response from PubMed API: {endpoint}"
                    )
                    return None

                return response.json()
            except requests.exceptions.RequestException as e:
                if attempt == retries - 1:
                    logger.error(f"Failed to fetch data from PubMed: {redact_secrets(e)}")
                    return None
                logger.warning(f"Request attempt {attempt + 1} failed: {redact_secrets(e)}")
                time.sleep(2 ** attempt)  # back off before retrying (1s, 2s, ...)
            except ValueError as e:
                logger.error(f"Failed to parse JSON response: {e!s}")
                return None
        return None
    
    def search_ids(
            self,
            query: str,
            max_results: int = 10,
            sort: str = "relevance",
            date_range: Optional[Dict[str, str]] = None,
            publication_type: Optional[List[str]] = None,         
    ) -> List[str]:

        filtered_query = query
        if publication_type:
            type_filter = " OR ".join(
                [f'"{pt}"[Publication Type]' for pt in publication_type]
            )
            filtered_query = f"({query}) AND ({type_filter})"
        if date_range:
            date_filter = (
                f"{date_range.get('from', '')}:"
                f"{date_range.get('to', '')}[Date - Publication]"
            )
            filtered_query = f"({filtered_query}) AND ({date_filter})"

        search_params: Dict[str, Union[str, int]] = {
            "db": "pubmed",
            "term": filtered_query,
            "retmax": max_results,
            "sort": "relevance" if sort == "relevance" else "pub+date",
            "retmode": "json",
            'api_key': self.DEFAULT_PUBMED_API_KEY
        }

        search_data = self._make_request("esearch.fcgi", search_params)
        if not search_data or "esearchresult" not in search_data:
            logger.error("Failed to retrieve search results")
            return []

        paper_ids = search_data["esearchresult"].get("idlist", [])
        if not paper_ids:
            return []
        
        return paper_ids
        

    def search_papers(
        self,
        query: str,
        max_results: int = 10,
        sort: str = "relevance",
        date_range: Optional[Dict[str, str]] = None,
        publication_type: Optional[List[str]] = None,
    ) -> List[Dict[str, str]]:
        r"""Search for biomedical papers in MEDLINE via PubMed with advanced
        filtering options.

        Args:
            query (str): The search query string.
            max_results (int, optional): Maximum number of results to return.
                (default: :obj:`10`)
            sort (str, optional): Sort order - 'relevance' or 'date'.
                (default: :obj:`"relevance"`)
            date_range (Optional[Dict[str, str]], optional): Date range filter
                with 'from' and 'to' dates in YYYY/MM/DD format.
                (default: :obj:`None`)
            publication_type (Optional[List[str]], optional): Filter by
                publication types (e.g., ["Journal Article", "Review"]).
                (default: :obj:`None`)

        Returns:
            List[Dict[str, str]]: List of papers with their metadata.
        """
        paper_ids = self.search_ids(query=query, max_results=max_results, sort=sort,
                                    date_range=date_range, publication_type=publication_type)
        print(f"  Batch fetching summaries for {len(paper_ids)} papers...")
        results = self._batch_get_summaries(paper_ids)

        # Abstracts and DOIs come from efetch XML (more reliable than esummary)
        print(f"  Batch fetching abstracts...")
        efetch_map = self._get_abstracts_batch(paper_ids, batch_size=100)

        for paper in results:
            entry = efetch_map.get(paper["id"], {})
            paper["abstract"] = entry.get("abstract")
            if entry.get("doi"):
                paper["doi"] = entry["doi"]

        return results

    def _batch_get_summaries(self, paper_ids: List[str], batch_size: int = 100) -> List[Dict[str, Any]]:
        """Batch fetch paper summaries (metadata) for multiple papers."""
        results = []

        for i in range(0, len(paper_ids), batch_size):
            batch_ids = paper_ids[i:i + batch_size]
            ids_str = ",".join(batch_ids)

            summary_params = {
                "db": "pubmed",
                "id": ids_str,
                "retmode": "json",
                "api_key": self.DEFAULT_PUBMED_API_KEY
            }

            summary_data = self._make_request("esummary.fcgi", summary_params)
            if not summary_data or "result" not in summary_data:
                continue

            for paper_id in batch_ids:
                paper_data = summary_data["result"].get(str(paper_id))
                if not paper_data or paper_id == "uids":
                    continue

                authors = paper_data.get("authors", [])
                author_names = []
                for author in authors:
                    if isinstance(author, dict) and "name" in author:
                        author_names.append(author["name"])
                    elif isinstance(author, str):
                        author_names.append(author)

                # 1. Try articleids array (most reliable — typed entries)
                eloc_doi = ""
                for aid in paper_data.get("articleids", []):
                    if isinstance(aid, dict) and aid.get("idtype", "").lower() == "doi":
                        eloc_doi = aid.get("value", "").strip()
                        break
                # 2. Fall back to elocationid string if articleids had no DOI
                if not eloc_doi:
                    eloc = paper_data.get("elocationid", "")
                    if eloc.lower().startswith("doi:"):
                        eloc_doi = eloc[4:].strip()
                    elif eloc.lower().startswith("doi "):
                        eloc_doi = eloc[4:].strip()

                results.append({
                    "id": str(paper_id),
                    "title": paper_data.get("title", ""),
                    "authors": ", ".join(author_names),
                    "journal": paper_data.get("source", ""),
                    "pub_date": paper_data.get("pubdate", ""),
                    "doi": eloc_doi,
                    "publication_types": paper_data.get("pubtype", []),
                    "abstract": None,  # Will be filled by batch abstract fetch
                })

        return results
    
    def _get_abstracts_batch(self, paper_ids: List[Union[str, int]], batch_size: int = 200) -> Dict[str, Dict]:
        """
        Batch fetch abstracts and DOIs for multiple papers in fewer API calls.
        NCBI allows up to 200 IDs per request.

        Args:
            paper_ids: List of PubMed IDs
            batch_size: Number of IDs per request (max 200)

        Returns:
            Dict mapping paper_id -> {"abstract": str|None, "doi": str|None}
        """
        results = {}

        for i in range(0, len(paper_ids), batch_size):
            batch_ids = paper_ids[i:i + batch_size]
            ids_str = ",".join(str(pid) for pid in batch_ids)

            params = {
                "db": "pubmed",
                "id": ids_str,
                "retmode": "xml",
                'api_key': self.DEFAULT_PUBMED_API_KEY
            }

            try:
                response = requests.get(f"{self.BASE_URL}/efetch.fcgi", params=params, timeout=30)
                response.raise_for_status()
                root = ET.fromstring(response.content)

                for article in root.findall(".//PubmedArticle"):
                    pmid_elem = article.find(".//PMID")
                    if pmid_elem is None:
                        continue
                    pmid = pmid_elem.text

                    abstract_texts = article.findall(".//Abstract/AbstractText")
                    if abstract_texts:
                        # itertext keeps the text inside and after inline markup (<i>, <sub>, <sup>)
                        sections = [" ".join("".join(elem.itertext()).split()) for elem in abstract_texts]
                        abstract = " ".join(section for section in sections if section)
                    else:
                        abstract = None

                    # DOI from the article's own ArticleIdList (cited references have one too), then ELocationID
                    doi_elem = article.find("./PubmedData/ArticleIdList/ArticleId[@IdType='doi']")
                    if doi_elem is None:
                        doi_elem = article.find("./MedlineCitation/Article/ELocationID[@EIdType='doi']")
                    doi = doi_elem.text.strip() if doi_elem is not None and doi_elem.text else None

                    results[pmid] = {"abstract": abstract, "doi": doi}

            except Exception as e:
                logger.error(f"Batch fetch failed for IDs {i}-{i+batch_size}: {redact_secrets(e)}")
                for pid in batch_ids:
                    results[str(pid)] = {"abstract": None, "doi": None}

        return results

    def get_paper_details(
        self,
        paper_id: Union[str, int],
        include_references: bool = False,
    ) -> Optional[Dict[str, Any]]:
        r"""Get detailed information about a specific paper.

        Uses :meth:`_batch_get_summaries` and :meth:`_get_abstracts_batch`
        internally so the field schema is identical to :meth:`search_papers`.

        Args:
            paper_id (Union[str, int]): PubMed ID of the paper.
            include_references (bool, optional): Whether to include referenced
                paper IDs. (default: :obj:`False`)

        Returns:
            Optional[Dict[str, Any]]: Paper metadata dict, or ``None`` if
            the paper was not found.
        """
        pid = str(paper_id)

        summaries = self._batch_get_summaries([pid])
        if not summaries:
            return None
        paper = summaries[0]

        efetch_map = self._get_abstracts_batch([pid])
        entry = efetch_map.get(pid, {})
        paper["abstract"] = entry.get("abstract")
        if entry.get("doi"):
            paper["doi"] = entry["doi"]

        if include_references:
            ref_params: Dict[str, Union[str, int]] = {
                "db": "pubmed",
                "id": pid,
                "linkname": "pubmed_pubmed_refs",
                "retmode": "json",
            }
            ref_data = self._make_request("elink.fcgi", ref_params)
            references: List[str] = []
            if ref_data and "linksets" in ref_data:
                try:
                    references = ref_data["linksets"][0]["linksetdbs"][0]["links"]
                except (KeyError, IndexError):
                    logger.warning(f"No references found for paper ID: {paper_id}")
            paper["references"] = references
        else:
            paper["references"] = None

        return paper


def pubmed_search_tool(
        query: str,
        max_results: int = 10,
        sort: str = "relevance",
        date_range: Optional[Dict[str, str]] = None,
        publication_type: Optional[List[str]] = None,
        data_cols: Optional[List[str]] = None,
        if_save: bool = False,
        save_filename: Optional[str] = None,):
        r"""Search for biomedical papers in MEDLINE via PubMed with advanced
                filtering options.

                Args:
                    query (str): The search query string.
                    max_results (int, optional): Maximum number of results to return.
                        (default: :obj:`10`)
                    sort (str, optional): Sort order - 'relevance' or 'date'.
                        (default: :obj:`"relevance"`)
                    date_range (Optional[Dict[str, str]], optional): Date range filter
                        with 'from' and 'to' dates in YYYY/MM/DD format.
                        (default: :obj:`None`)
                    publication_type (Optional[List[str]], optional): Filter by
                        publication types (e.g., ["Journal Article", "Review"]).
                        (default: :obj:`None`)
        Returns:
                List[Dict[str, str]]: List of papers with their metadata.
            """

        pubmed = PubMedToolkit()
        searched_papers = pubmed.search_papers(
            query,
            max_results=max_results,
            sort=sort,
            date_range=date_range,
            publication_type=publication_type
        )

        # No columns requested: return all columns
        if not data_cols:
            if if_save:
                filename = save_filename if save_filename else "pubmed_search_results.csv"
                save_search_results(searched_papers, cols=data_cols, filename=filename)
                # Return summary only to avoid context overflow
                return {
                    "status": "ok",
                    "saved_to": filename,
                    "num_papers": len(searched_papers),
                    "message": f"Successfully saved {len(searched_papers)} papers to {filename}"
                }
            return searched_papers

        # Keep only the requested columns
        final_results = []
        for paper in searched_papers:
            filtered_paper = {}
            for col in data_cols:
                if col == "citation_count":
                    # Skip citation_count - too slow (individual API call per paper)
                    filtered_paper["citation_count"] = None
                else:
                    filtered_paper[col] = paper.get(col, None)
            final_results.append(filtered_paper)

        if if_save:
            filename = save_filename if save_filename else "pubmed_search_results.csv"
            save_search_results(final_results, cols=data_cols, filename=filename)
            # Return summary only to avoid context overflow
            return {
                "status": "ok",
                "saved_to": filename,
                "num_papers": len(final_results),
                "message": f"Successfully saved {len(final_results)} papers to {filename}"
            }

        return final_results


def pmid2biocxml(pmid):
    """Get BioC XML from PubMed Central"""
    base_url = "https://www.ncbi.nlm.nih.gov/research/bionlp/RESTful/pmcoa.cgi/BioC_xml/{pmid}/unicode"
    
    request_url = base_url.format(pmid=pmid)
    response = requests.get(request_url)

    return response.text


# Semantic Scholar rate limiter: max 1 request per second
_ss_lock = threading.Lock()
_ss_last_call = 0.0

def _ss_rate_limit():
    global _ss_last_call
    with _ss_lock:
        elapsed = time.time() - _ss_last_call
        if elapsed < 1.0:
            time.sleep(1.0 - elapsed)
        _ss_last_call = time.time()


def get_text_from_pdf_url(pdf_url, hard_timeout: float = 60.0):
    """
    Download PDF from URL and extract text content using PyMuPDF

    Args:
        pdf_url: URL to the PDF file
        hard_timeout: maximum wall-clock seconds for the whole download and extraction. requests'
            own timeout only bounds the gap between reads, so a slow trickle of data never trips
            it; the work runs in a background thread bounded by future.result(timeout=...).

    Returns:
        Extracted text content as string, or None if extraction fails
    """
    def _download_and_extract():
        import fitz  # PyMuPDF
        from io import BytesIO

        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept": "application/pdf,*/*",
            "Referer": pdf_url,
        }
        # requests' timeout only bounds the gap between reads, so a slow trickle never trips it;
        # cumulative wall-clock time is tracked here as a second safeguard next to future.result(timeout=...)
        start = time.monotonic()
        chunks = []
        with requests.get(pdf_url, headers=headers, timeout=30, stream=True) as response:
            if response.status_code != 200:
                print(f"    Failed to download PDF: HTTP {response.status_code}")
                return None
            for chunk in response.iter_content(chunk_size=65536):
                if time.monotonic() - start > hard_timeout:
                    print(f"    ✗ PDF download exceeded hard timeout ({hard_timeout:.0f}s) mid-stream, aborting")
                    return None
                if chunk:
                    chunks.append(chunk)

        pdf_bytes = BytesIO(b"".join(chunks))
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")

        text = ""
        for page in doc:
            text += page.get_text()

        page_count = doc.page_count
        doc.close()
        print(f"    ✓ Extracted {len(text)} characters from PDF ({page_count} pages)")
        return text

    print(f"    Downloading PDF from {pdf_url[:50]}...")
    pool = ThreadPoolExecutor(max_workers=1)
    future = pool.submit(_download_and_extract)
    try:
        return future.result(timeout=hard_timeout)
    except FuturesTimeoutError:
        print(f"    ✗ PDF download exceeded hard timeout ({hard_timeout:.0f}s), giving up")
        return None
    except ImportError:
        print(f"    Error: PyMuPDF not installed. Install with: pip install PyMuPDF")
        return None
    except Exception as e:
        print(f"    PDF extraction error: {e}")
        return None
    finally:
        # Do not wait for a download thread that may still be stuck; it is cleaned up when it ends
        pool.shutdown(wait=False)


# A line holding nothing but a reference-list heading ("References", "## References", "7. References:")
_REF_HEADING_RE = re.compile(
    r'^[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*|__)?(?:\d{1,2}\.?[ \t]+)?'
    r'(?:references|bibliography|works cited)(?:\*\*|__)?[ \t]*:?[ \t]*\r?$',
    re.IGNORECASE | re.MULTILINE,
)

# Headings and notices that publisher pages show in place of the article body
_PREVIEW_PAGE_RE = re.compile(
    r'^#{1,6}[ \t]*(?:get full access to this article|section snippets)[ \t]*\r?$'
    r'|this is a preview of subscription content',
    re.IGNORECASE | re.MULTILINE,
)

_HTML_BLOCK_TAGS = [
    "p", "div", "section", "article", "main", "li", "ul", "ol", "dl", "dt", "dd", "table", "tr",
    "h1", "h2", "h3", "h4", "h5", "h6", "figure", "figcaption", "blockquote", "pre", "br", "hr",
]


def _html_article_text(html: str, min_body_chars: int = 6000) -> Optional[str]:
    """
    Visible text of an HTML article page, one line per block element.

    Returns None when the page carries no article body (login, abstract-only or preview page),
    i.e. less than min_body_chars of paragraph text before the reference list.
    """
    soup = BeautifulSoup(html, "lxml")
    for tag in soup(["script", "style", "noscript", "template", "svg", "nav", "header", "footer", "aside"]):
        tag.decompose()
    for cell in soup.find_all(["td", "th"]):
        cell.insert_after(" ")
    for block in soup.find_all(_HTML_BLOCK_TAGS):
        block.insert_before("\n")
        block.insert_after("\n")
    lines = [" ".join(line.split()) for line in soup.get_text().split("\n")]
    text = re.sub(r'\n{3,}', '\n\n', "\n".join(lines)).strip()

    headings = list(_REF_HEADING_RE.finditer(text))
    body = text[:headings[-1].start()] if headings else text
    # An abstract alone stays far below the threshold; reference entries are not counted
    body_chars = sum(len(line) for line in body.split("\n") if len(line) >= 200)
    return text if body_chars >= min_body_chars else None


def _jats_article_text(xml: str) -> Optional[str]:
    """Title, abstract and body of a JATS article as text with markdown headings, without the
    reference list. Returns None when the article has no body."""
    soup = BeautifulSoup(xml, "lxml-xml")
    body = soup.find("body")
    if body is None:
        return None
    lines = []
    title = soup.find("article-title")
    if title is not None:
        lines.append("# " + " ".join(title.get_text().split()))
    for part, heading in ((soup.find("abstract"), "## Abstract"), (body, None)):
        if part is None:
            continue
        if heading:
            lines.append(heading)
        for node in part.find_all(["title", "p", "tr"]):
            if node.name == "p" and node.find_parent(["tr", "p"]) is not None:
                continue  # part of a table row or of an enclosing paragraph
            if node.name == "tr":
                text = " | ".join(" ".join(cell.get_text().split()) for cell in node.find_all(["th", "td"]))
            else:
                text = " ".join(node.get_text().split())
            if text:
                lines.append(f"## {text}" if node.name == "title" else text)
    return "\n\n".join(lines)


def get_fulltext(pmid, doi=None, resource_folder=None):
    """
    Get full text from PubMed Central or publisher website

    This tool tries strategies in order:
    0. Local PDF file  (if resource_folder is provided and {pmid}.pdf exists)
    1. NCBI PubMed Central BioC XML (free, structured XML)
    2. Europe PMC full-text XML (free, covers many EU/UKRI-funded papers)
    3. Elsevier Full-Text API (covers ScienceDirect, Lancet, JACC, etc.)
    4. Wiley TDM API (covers onlinelibrary.wiley.com journals)
    5. Springer Nature OA API (covers Nature, BMC, Springer journals)
    6. PLOS API (all PLOS journals are open access)
    7. Semantic Scholar open-access PDF (free)
    8. OpenAlex open-access locations (free, repository copies)
    9. Unpaywall (free, finds legal open-access versions via DOI)
    10. CrossRef TDM links (free, publisher-registered text-mining links)
    11. citation_pdf_url meta tag (generic — covers Cambridge Core and others)
    12. Jina AI Reader (free/paid, scrapes publisher website via DOI)
    13. Firecrawl (paid, handles JavaScript-heavy publisher sites)

    Args:
        pmid: PubMed ID (required)
        doi: DOI (optional, needed for Unpaywall, Jina Reader and Firecrawl fallback)
        resource_folder: Optional path to a local folder containing full-text PDFs
                         named by PMID (e.g. /resource/24113040.pdf).  When provided
                         and the file exists, its text is returned immediately without
                         hitting any remote API.

    Returns:
        str: Full text content (XML or markdown), or None if not found

    Example:
        >>> content = get_fulltext('12345678', '10.1001/jama.2020.1234')
        >>> if content:
        >>>     print(f"Retrieved {len(content)} characters")
    """
    if resource_folder:
        pdf_path = os.path.join(resource_folder, f"{pmid}.pdf")
        if os.path.isfile(pdf_path):
            print(f"  Trying local PDF for PMID {pmid}...")
            try:
                import fitz
                doc = fitz.open(pdf_path)
                full_text = "\n".join(page.get_text() for page in doc).strip()
                page_count = doc.page_count
                doc.close()
                if full_text:
                    print(f"  ✓ Extracted {len(full_text)} chars from local PDF ({page_count} pages)")
                    return full_text
                print(f"  ✗ Local PDF yielded no text")
            except Exception as e:
                print(f"  ✗ Local PDF error: {e}")
        else:
            print(f"  ✗ Local PDF not found for PMID {pmid}")
 
    # ── Strategy 1: NCBI PMC BioC XML ──────────────────────────────────────
    print(f"  Trying PMC BioC XML for PMID {pmid}...")
    try:
        pmc_xml = pmid2biocxml(pmid)
        if pmc_xml and len(pmc_xml.strip()) > 100 and "<passage>" in pmc_xml:
            print(f"  ✓ PMC BioC XML ({len(pmc_xml)} chars)")
            return pmc_xml
        print(f"  ✗ PMC BioC: empty or invalid XML")
    except Exception as e:
        print(f"  ✗ PMC BioC error: {e}")
 
    # ── Strategy 2: Europe PMC full-text XML ──────────────────────────────────
    # Covers many EU/UKRI/Wellcome/NIH-funded papers not in NCBI PMC; no API key required.
    print(f"  Trying Europe PMC for PMID {pmid}...")
    try:
        # The full-text endpoint is keyed by PMCID, so the PMID is resolved first
        epmc_base = "https://www.ebi.ac.uk/europepmc/webservices/rest"
        epmc_search = requests.get(
            f"{epmc_base}/search",
            params={"query": f"EXT_ID:{pmid} AND SRC:MED", "format": "json", "resultType": "lite"},
            timeout=15,
        )
        epmc_hits = []
        if epmc_search.status_code == 200:
            epmc_hits = epmc_search.json().get("resultList", {}).get("result", [])
        pmcid = epmc_hits[0].get("pmcid") if epmc_hits else None
        if epmc_search.status_code != 200:
            print(f"  ✗ Europe PMC: HTTP {epmc_search.status_code}")
        elif not pmcid:
            print(f"  ✗ Europe PMC: not in Europe PMC")
        else:
            epmc_resp = requests.get(f"{epmc_base}/{pmcid}/fullTextXML", timeout=15)
            if epmc_resp.status_code == 200:
                epmc_xml = epmc_resp.text
                # JATS XML is reduced to its text, so later steps read it like any other full text
                epmc_text = _jats_article_text(epmc_xml) if epmc_xml and "<body" in epmc_xml else None
                if epmc_text and len(epmc_text) > 2000:
                    print(f"  ✓ Europe PMC full text ({len(epmc_text)} chars)")
                    return epmc_text
                print(f"  ✗ Europe PMC: too short or no <body>")
            elif epmc_resp.status_code == 404:
                print(f"  ✗ Europe PMC: not in Europe PMC")
            else:
                print(f"  ✗ Europe PMC: HTTP {epmc_resp.status_code}")
    except Exception as e:
        print(f"  ✗ Europe PMC error: {e}")
 
    # ── Strategy 3: Elsevier Full-Text API ──────────────────────────────────
    # view=FULL is required — without it, Elsevier returns only metadata (no text).
    els_api_key = os.getenv("ELSEVIER_API_KEY")
    publisher = doi_publisher(doi)
    if els_api_key and doi:
        print(f"  Trying Elsevier API for DOI {doi}...")
        try:
            els_resp = requests.get(
                f"https://api.elsevier.com/content/article/doi/{doi}",
                headers={
                    "X-ELS-APIKey":    els_api_key,
                    "X-ELS-Insttoken": os.getenv("ELSEVIER_INST_TOKEN", ""),
                    "Accept":          "text/xml",
                },
                params={"view": "FULL"},
                timeout=15,
            )
            if els_resp.status_code == 200:
                els_xml = els_resp.text
                # A genuine full-text response is large; metadata-only is tiny
                if els_xml and len(els_xml.strip()) > 2000:
                    print(f"  ✓ Elsevier full-text API ({len(els_xml)} chars)")
                    return els_xml
                print(f"  ✗ Elsevier API: response too short — likely metadata only")
            elif els_resp.status_code == 404:
                print(f"  ✗ Elsevier API: DOI not found (not an Elsevier journal)")
            elif els_resp.status_code == 401:
                print(f"  ✗ Elsevier API: invalid API key — body: {els_resp.text[:300]}")
            elif els_resp.status_code == 403:
                print(f"  ✗ Elsevier API: no entitlement (check insttoken / VPN) — body: {els_resp.text[:300]}")
            else:
                print(f"  ✗ Elsevier API: HTTP {els_resp.status_code}")
        except Exception as e:
            print(f"  ✗ Elsevier API error: {e}")
    elif not doi:
        print(f"  ⊘ Skipping Elsevier API (no DOI)")
 
    # ── Strategy 4: Wiley TDM API ───────────────────────────────────────────────
    wiley_api_key = os.getenv("WILEY_TDM_API_KEY")
    if wiley_api_key and doi:
        print(f"  Trying Wiley TDM API for DOI {doi}...")
        try:
            wiley_resp = requests.get(
                f"https://api.wiley.com/onlinelibrary/tdm/v1/articles/{doi}",
                headers={"Wiley-TDM-Client-Token": wiley_api_key, "Accept": "application/pdf"},
                timeout=20,
            )
            if wiley_resp.status_code == 200:
                content_type = wiley_resp.headers.get("Content-Type", "")
                if "pdf" in content_type.lower():
                    from io import BytesIO
                    import fitz
                    doc = fitz.open(stream=BytesIO(wiley_resp.content), filetype="pdf")
                    text = "".join(page.get_text() for page in doc)
                    page_count = doc.page_count
                    doc.close()
                    if text and len(text) > 500:
                        print(f"  ✓ Wiley TDM PDF ({len(text)} chars, {page_count} pages)")
                        return text
                    print(f"  ✗ Wiley TDM: PDF extracted no text")
                else:
                    print(f"  ✗ Wiley TDM: unexpected content type: {content_type}")
            elif wiley_resp.status_code == 404:
                print(f"  ✗ Wiley TDM: not a Wiley journal")
            elif wiley_resp.status_code == 401:
                print(f"  ✗ Wiley TDM: invalid API key")
            else:
                print(f"  ✗ Wiley TDM: HTTP {wiley_resp.status_code}")
        except Exception as e:
            print(f"  ✗ Wiley TDM error: {e}")
    elif not doi:
        print(f"  ⊘ Skipping Wiley TDM (no DOI)")
 
    # ── Strategy 5: Springer Nature TDM API ─────────────────────────────────────
    # Covers Nature, BMJ Open, Springer, BioMed Central journals.
    # Free API key: https://dev.springernature.com
    springer_api_key = os.getenv("SPRINGER_API_KEY")
    if springer_api_key and doi:
        print(f"  Trying Springer Nature API for DOI {doi}...")
        try:
            # Springer Nature OA API: DOI goes in query param, not URL path
            sn_resp = requests.get(
                "https://api.springernature.com/openaccess/jats",
                params={"q": f"doi:{doi}", "api_key": springer_api_key},
                timeout=15,
            )
            if sn_resp.status_code == 200:
                sn_text = sn_resp.text
                if sn_text and len(sn_text.strip()) > 500 and "<body" in sn_text:
                    print(f"  ✓ Springer Nature OA JATS XML ({len(sn_text)} chars)")
                    return sn_text
                print(f"  ✗ Springer Nature OA: too short or no body")
            elif sn_resp.status_code == 404:
                print(f"  ✗ Springer Nature: DOI not found or not OA")
            else:
                print(f"  ✗ Springer Nature: HTTP {sn_resp.status_code}")
        except Exception as e:
            print(f"  ✗ Springer Nature error: {redact_secrets(e)}")
    elif not doi:
        print(f"  ⊘ Skipping Springer Nature API (no DOI)")
 
    # ── Strategy 6: PLOS API ────────────────────────────────────────────────────
    # All PLOS journals are open access; no API key required.
    if doi and (doi.startswith("10.1371") or publisher == "plos"):
        print(f"  Trying PLOS API for DOI {doi}...")
        try:
            plos_resp = requests.get(
                "https://api.plos.org/search",
                params={"q": f'id:"{doi}"', "fl": "id,body", "wt": "json"},
                timeout=15,
            )
            if plos_resp.status_code == 200:
                docs = plos_resp.json().get("response", {}).get("docs", [])
                if docs and docs[0].get("body"):
                    body = docs[0]["body"]
                    if len(body) > 500:
                        print(f"  ✓ PLOS API full text ({len(body)} chars)")
                        return body
                print(f"  ✗ PLOS API: no body in response")
            else:
                print(f"  ✗ PLOS API: HTTP {plos_resp.status_code}")
        except Exception as e:
            print(f"  ✗ PLOS API error: {e}")
 
    # ── Strategy 7: Semantic Scholar OA PDF ────────────────────────────────
    print(f"  Trying Semantic Scholar for PMID {pmid}...")
    try:
        _ss_rate_limit()
        ss_headers = {}
        ss_api_key = os.getenv("SEMANTIC_SCHOLAR_API_KEY")
        if ss_api_key:
            ss_headers["x-api-key"] = ss_api_key

        ss_resp = requests.get(
            f"https://api.semanticscholar.org/graph/v1/paper/PMID:{pmid}"
            f"?fields=openAccessPdf,isOpenAccess",
            headers=ss_headers,
            timeout=10,
        )
        if ss_resp.status_code == 429:
            print(f"  ✗ Semantic Scholar rate limited — set SEMANTIC_SCHOLAR_API_KEY")
        elif ss_resp.status_code == 200:
            ss_data = ss_resp.json()

            pdf_urls = []

            oa_pdf = ss_data.get("openAccessPdf")
            if oa_pdf and oa_pdf.get("url"):
                pdf_urls.append(oa_pdf["url"])

            if pdf_urls:
                for oa_url in pdf_urls:
                    print(f"  Semantic Scholar trying: {oa_url[:80]}...")
                    pdf_text = get_text_from_pdf_url(oa_url)
                    if pdf_text and len(pdf_text) > 500:
                        print(f"  ✓ Semantic Scholar PDF ({len(pdf_text)} chars)")
                        return pdf_text
                print(f"  ✗ Semantic Scholar: all {len(pdf_urls)} PDF location(s) failed")
            else:
                print(f"  ✗ Semantic Scholar: no OA PDF locations found")
        else:
            print(f"  ✗ Semantic Scholar: HTTP {ss_resp.status_code}")
    except Exception as e:
        print(f"  ✗ Semantic Scholar error: {e}")
 
    # ── Strategy 8: OpenAlex OA locations ───────────────────────────────────────
    # Often finds OA versions Unpaywall misses (repository copies). No API key; an email gives
    # the polite pool (higher rate limits).
    if doi:
        print(f"  Trying OpenAlex for DOI {doi}...")
        try:
            oa_email = os.getenv("UNPAYWALL_EMAIL", "researcher@example.com")
            oa_resp = requests.get(
                f"https://api.openalex.org/works/doi:{doi}",
                params={"mailto": oa_email},
                timeout=10,
            )
            if oa_resp.status_code == 200:
                work = oa_resp.json()
                locations = [l for l in (work.get("locations") or []) if l.get("is_oa")]
                best = work.get("best_oa_location")
                if best:
                    locations = [best] + [l for l in locations if l != best]
                pdf_tried = set()
                for loc in locations:
                    pdf_url = loc.get("pdf_url")
                    if not pdf_url or pdf_url in pdf_tried:
                        continue
                    pdf_tried.add(pdf_url)
                    print(f"  Trying OpenAlex PDF: {pdf_url[:60]}...")
                    pdf_text = get_text_from_pdf_url(pdf_url)
                    if pdf_text and len(pdf_text) > 500:
                        print(f"  ✓ OpenAlex PDF ({len(pdf_text)} chars)")
                        return pdf_text
                print(f"  ✗ OpenAlex: no usable PDF URL found")
            elif oa_resp.status_code == 404:
                print(f"  ✗ OpenAlex: DOI not found")
            else:
                print(f"  ✗ OpenAlex: HTTP {oa_resp.status_code}")
        except Exception as e:
            print(f"  ✗ OpenAlex error: {redact_secrets(e)}")
 
    # ── Strategy 9: Unpaywall ───────────────────────────────────────────────
    if doi:
        print(f"  Trying Unpaywall for DOI {doi}...")
        try:
            email = os.getenv("UNPAYWALL_EMAIL", "researcher@example.com")
            uw_resp = requests.get(
                f"https://api.unpaywall.org/v2/{doi}?email={email}", timeout=15
            )
            if uw_resp.status_code == 200:
                uw_data = uw_resp.json()
                best = uw_data.get("best_oa_location")
                all_locs = uw_data.get("oa_locations", [])
                repo_loc = next(
                    (l for l in all_locs if l != best and l.get("host_type") == "repository"),
                    None,
                )
                for loc in [l for l in [best, repo_loc] if l]:
                    label = loc.get("host_type", "?")
                    pdf_url = loc.get("url_for_pdf")
                    if pdf_url:
                        print(f"  Trying Unpaywall {label} PDF: {pdf_url[:60]}...")
                        pdf_text = get_text_from_pdf_url(pdf_url)
                        if pdf_text and len(pdf_text) > 500:
                            print(f"  ✓ Unpaywall {label} PDF ({len(pdf_text)} chars)")
                            return pdf_text
                        print(f"  ✗ Unpaywall {label} PDF failed")
                print(f"  ✗ Unpaywall: no direct PDF available")
            else:
                print(f"  ✗ Unpaywall: HTTP {uw_resp.status_code}")
        except requests.exceptions.Timeout:
            print(f"  ✗ Unpaywall timed out")
        except Exception as e:
            print(f"  ✗ Unpaywall error: {redact_secrets(e)[:100]}")
 
    # ── Strategy 10: CrossRef TDM links ─────────────────────────────────────
    # CrossRef metadata sometimes carries a publisher-registered text-mining link (plain JSON, no key).
    # Some publishers gate it behind a click-through token; ELSEVIER_API_KEY is sent for that case.
    if doi:
        print(f"  Trying CrossRef TDM links for DOI {doi}...")
        try:
            cr_resp = requests.get(
                f"https://api.crossref.org/works/{doi}",
                params={"mailto": os.getenv("UNPAYWALL_EMAIL", "researcher@example.com")},
                timeout=15,
            )
            if cr_resp.status_code == 200:
                links = cr_resp.json().get("message", {}).get("link", []) or []
                tdm_links = [
                    l for l in links
                    if l.get("intended-application") == "text-mining" and l.get("URL")
                ]
                if not tdm_links:
                    print(f"  ✗ CrossRef: no text-mining links registered")
                click_token = os.getenv("ELSEVIER_API_KEY")
                cr_headers = {"CR-Clickthrough-Client-Token": click_token} if click_token else {}
                for link in tdm_links:
                    link_url = link["URL"]
                    content_type = (link.get("content-type") or "").lower()
                    print(f"  Trying CrossRef TDM link ({content_type or 'unknown'}): {link_url[:60]}...")
                    if "pdf" in content_type or link_url.lower().endswith(".pdf"):
                        text = get_text_from_pdf_url(link_url)
                    else:
                        try:
                            link_resp = requests.get(link_url, headers=cr_headers, timeout=20)
                            text = link_resp.text if link_resp.status_code == 200 else None
                            # A web page counts only if it holds the article body, not a login or preview page
                            if text and ("html" in link_resp.headers.get("Content-Type", "").lower()
                                         or re.match(r'\s*<(?:!doctype html|html)', text, re.IGNORECASE)):
                                text = _html_article_text(text)
                        except Exception:
                            text = None
                    if text and len(text.strip()) > 500:
                        print(f"  ✓ CrossRef TDM link ({len(text)} chars)")
                        return text
                    print(f"  ✗ CrossRef TDM link: no usable content")
            else:
                print(f"  ✗ CrossRef: HTTP {cr_resp.status_code}")
        except Exception as e:
            print(f"  ✗ CrossRef error: {redact_secrets(e)[:100]}")

    # ── Strategy 11: citation_pdf_url meta tag ──────────────────────────────
    # Most publishing platforms embed <meta name="citation_pdf_url"> on the landing page (the tag
    # Google Scholar relies on), so no site-specific scraper is needed.
    if doi:
        print(f"  Trying citation_pdf_url meta tag for DOI {doi}...")
        try:
            landing_resp = requests.get(
                f"https://doi.org/{doi}",
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                                  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
                },
                timeout=20,
            )
            if landing_resp.status_code == 200:
                match = re.search(
                    r'<meta[^>]+name=["\']citation_pdf_url["\'][^>]+content=["\']([^"\']+)["\']',
                    landing_resp.text, re.IGNORECASE,
                )
                if match:
                    pdf_url = match.group(1)
                    print(f"  Found citation_pdf_url: {pdf_url[:60]}...")
                    pdf_text = get_text_from_pdf_url(pdf_url)
                    if pdf_text and len(pdf_text) > 500:
                        print(f"  ✓ citation_pdf_url PDF ({len(pdf_text)} chars)")
                        return pdf_text
                    print(f"  ✗ citation_pdf_url: PDF fetch failed")
                else:
                    print(f"  ✗ No citation_pdf_url meta tag found")
            else:
                print(f"  ✗ Landing page: HTTP {landing_resp.status_code}")
        except requests.exceptions.Timeout:
            print(f"  ✗ Landing page timed out")
        except Exception as e:
            print(f"  ✗ citation_pdf_url error: {str(e)[:100]}")

    # ── Strategy 12: Jina AI Reader ────────────────────────────────────────
    if doi:
        print(f"  Trying Jina AI Reader for DOI {doi}...")
        try:
            jina_url = f"https://r.jina.ai/https://doi.org/{doi}"
            headers = {"X-Return-Format": "markdown"}
            jina_api_key = os.getenv("JINA_API_KEY")
            if jina_api_key:
                headers["Authorization"] = f"Bearer {jina_api_key}"
            resp = requests.get(jina_url, headers=headers, timeout=45)
            if resp.status_code == 200:
                content = resp.text
                _error_signals = [
                    "cookies turned off", "cookies are disabled",
                    "enable cookies", "javascript is disabled",
                    "access denied", "403 forbidden", "sign in to continue",
                ]
                if any(sig in content.lower() for sig in _error_signals):
                    print(f"  ✗ Jina: returned auth/cookie error page")
                elif _PREVIEW_PAGE_RE.search(content):
                    print(f"  ✗ Jina: returned a preview page without the article body")
                elif len(content) > 10000:
                    print(f"  ✓ Jina Reader ({len(content)} chars)")
                    return content
                else:
                    print(f"  ✗ Jina: insufficient content")
            else:
                print(f"  ✗ Jina: HTTP {resp.status_code}")
        except requests.exceptions.Timeout:
            print(f"  ✗ Jina timed out (45s)")
        except Exception as e:
            print(f"  ✗ Jina error: {str(e)[:100]}")
 
    # ── Strategy 13: Firecrawl ─────────────────────────────────────────────
    if doi:
        print(f"  Trying Firecrawl for DOI {doi}...")
        try:
            from camel.loaders import Firecrawl
            firecrawl_api_key = os.getenv("FIRECRAWL_API_KEY")
            if not firecrawl_api_key:
                print(f"  ✗ FIRECRAWL_API_KEY not set")
            else:
                firecrawl = Firecrawl(api_key=firecrawl_api_key)

                # proxy="auto": Firecrawl retries server-side with anti-bot proxies within one billed request
                _firecrawl_rate_limiter.acquire()
                result = firecrawl.scrape(
                    url=f"https://doi.org/{doi}",
                    params={
                        "formats": ["markdown"],
                        "onlyMainContent": True,
                        "timeout": 60000,
                        "waitFor": 2000,
                        "proxy": "auto",
                    },
                )
                if result and "markdown" in result and len(result["markdown"]) > 10000:
                    if not _PREVIEW_PAGE_RE.search(result["markdown"]):
                        print(f"  ✓ Firecrawl ({len(result['markdown'])} chars)")
                        return result["markdown"]
                    print(f"  ✗ Firecrawl: returned a preview page without the article body")
                else:
                    print(f"  ✗ Firecrawl: insufficient content")
        except ImportError:
            print(f"  ✗ Firecrawl not installed: pip install firecrawl-py")
        except Exception as e:
            print(f"  ✗ Firecrawl error: {str(e)[:200]}")
    else:
        print(f"  ⊘ Skipping web scraping (no DOI)")
 
    print(f"  ✗ No full text found for PMID {pmid}")
    return None

def parse_bioc_xml(path):
    """
    Parse BioC XML text to a list of dictionary of each passage
    and its metadata

    Parameters
    ----------
    path: str
        Path to the BioC formatted XML file.
        Or the input xml text.

    Return
    ------
    dict_bioc: list
        A list contains all dictionary of passage with its metadata.
        Metadata includes 'pmid', 'pmc', 'section' name of an article, and section 'text'
    """
    if os.path.exists(path):
        bioc_text = open(path, "r").read()
    else:
        bioc_text = path
    soup = BeautifulSoup(bioc_text, features="xml")
    passages = soup.find_all("passage")
    passage_dic = list()
    ref_dic = list()
    table_dic = list()

    for passage in passages:
        infons = passage.find_all("infon")
        section = [info.text for info in infons if info.get("key") == "section_type"]
        if len(section) == 0:
            section = ""
        else:
            section = section[0]

        pmid = [info.text for info in infons if info.get("key") == "article-id_pmid"]
        if len(pmid) == 0:
            pmid = ""
        else:
            pmid = pmid[0]

        pmcid = [info.text for info in infons if info.get("key") == "article-id_pmc"]
        if len(pmcid) == 0:
            pmcid = ""
        else:
            pmcid = pmcid[0]


        if section == "REF":
            texts = passage.find_all("text")
            texts = ". ".join([t.text for t in texts])
            ref_dic.append(
                {
                    "pmid": pmid,
                    "pmc": pmcid,
                    "section": section,
                    "content": texts,
                }
            )

        elif section == "TABLE":
            tab_ele_type = passage.find("infon", {"key": "type"})
            if tab_ele_type is not None: tab_ele_type = tab_ele_type.text
            tab_id = passage.find("infon", {"key": "id"})
            if tab_id is not None: tab_id = tab_id.text
            texts = passage.find_all("text")
            texts = ". ".join([t.text for t in texts])
            table_dic.append(
                {
                    "pmid": pmid,
                    "pmc": pmcid,
                    "section": section,
                    "tab_id": tab_id,
                    "tab_ele_type": tab_ele_type,
                    "content": texts,
                }
            )


        else:
            texts = passage.find_all("text")
            texts = ". ".join([t.text for t in texts])
            passage_dic.append(
                {
                    "pmid": pmid,
                    "pmc": pmcid,
                    "section": section,
                    "content": texts,
                }
            )

    return {
        "passage": passage_dic,
        "ref": ref_dic,
        "table": table_dic,
    }


def extract_fulltext_content(content: str) -> str:
    """
    Reduce full-text content to plain readable text for LLM consumption.

    For BioC XML (from PubMed Central): strips all XML markup and extracts
    only the prose from <passage> elements and <table> elements, joined in
    document order.  This can reduce a 240 000-char BioC XML file to
    ~30 000-40 000 chars of actual text.

    For Markdown (from Jina / Firecrawl): returned as-is.

    Args:
        content: Raw full-text string (BioC XML or Markdown)

    Returns:
        Plain text string ready to pass to a language model.
    """
    if "<passage>" not in content or "<infon" not in content:
        return content  # already markdown / plain text

    parsed = parse_bioc_xml(content)

    parts = []

    # All non-reference passages in document order
    for p in parsed.get("passage", []):
        text = (p.get("content") or "").strip()
        sec  = (p.get("section") or "").upper()
        if text and sec != "REF":
            if sec:
                parts.append(f"[{sec}]\n{text}")
            else:
                parts.append(text)

    for t in parsed.get("table", []):
        text     = (t.get("content") or "").strip()
        tab_id   = t.get("tab_id") or ""
        ele_type = t.get("tab_ele_type") or ""
        if text:
            label = f"[TABLE {tab_id} {ele_type}]".strip()
            parts.append(f"{label}\n{text}")

    return "\n\n".join(parts)


def strip_references(text: str) -> str:
    """Remove reference/bibliography section and return clean content for LLM.

    For BioC XML: delegates to extract_fulltext_content (REF passages already skipped).
    For Markdown / plain text: cuts at the last line that is only a References heading, looking
    past the first third of the text; text without such a heading is returned whole.
    """
    if "<passage>" in text and "<infon" in text:
        return extract_fulltext_content(text)
    # A heading in the first third is a contents entry or page navigation, not the reference list
    headings = [m for m in _REF_HEADING_RE.finditer(text) if m.start() >= len(text) / 3]
    if headings:
        text = text[:headings[-1].start()]
    return text.strip()
