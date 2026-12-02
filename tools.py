import time
import random
import os
import requests
import pandas as pd
from utils import *
import xml.etree.ElementTree as ET
from camel.toolkits import FunctionTool, SearchToolkit, HumanToolkit, FileToolkit, BrowserToolkit, PubMedToolkit
from camel.logger import get_logger
from pydantic import BaseModel, Field
from typing import Dict, Any, Optional, Set, Tuple, Union
from camel.loaders import Firecrawl


class MeshLookUp:
    def __init__(self):
        self.LOOKUP_DESC = "https://id.nlm.nih.gov/mesh/lookup/descriptor"
        self.SPARQL_ENDPOINT = "https://id.nlm.nih.gov/mesh/sparql"

    def top1_mesh_descriptor(self, term: str) -> Tuple[str, str]:
        """
        Step 1: Get the UI (ID) and Standard Label.
        Uses exact match first, then contains match with validation.
        """
        term = term.strip()
        term_lower = term.lower()
        try:
            params = {"label": term, "match": "exact", "limit": 1}
            r = requests.get(self.LOOKUP_DESC, params=params, timeout=10)
            r.raise_for_status()
            hits = r.json()

            if not hits:
                # Fall back to a "contains" match
                params["match"] = "contains"
                params["limit"] = 1
                r = requests.get(self.LOOKUP_DESC, params=params, timeout=10)
                r.raise_for_status()
                hits = r.json()

            if not hits:
                raise RuntimeError(f"No descriptor found for term={term!r}")

            uri = hits[0]["resource"]
            ui = uri.rstrip("/").split("/")[-1]
            return ui, hits[0]["label"]

        except requests.RequestException as e:
            raise RuntimeError(f"Network error during MeSH lookup: {e}")

    def _get_details_sparql(self, ui: str) -> Dict[str, str]:
        """
        Step 2: Traverse Graph.
        Excludes 'PublicationType' from 'seeAlso' results.
        """
        ui = ui.strip()
        query = f"""
        PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
        PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
        PREFIX meshv: <http://id.nlm.nih.gov/mesh/vocab#>
        PREFIX mesh: <http://id.nlm.nih.gov/mesh/>

        SELECT DISTINCT ?scopeNote ?entryTerm ?seeAlsoLabel ?broaderLabel
        WHERE {{
            BIND(mesh:{ui} AS ?d)

            # 1. SCOPE NOTE (Property Path via Preferred Concept)
            OPTIONAL {{ ?d meshv:preferredConcept/meshv:scopeNote ?scopeNote . }}

            # 2. ENTRY TERMS (Property Path via Preferred Concept)
            OPTIONAL {{ ?d meshv:preferredConcept/meshv:term/meshv:prefLabel ?entryTerm . }}

        }}
        """

        try:
            r = requests.get(
                self.SPARQL_ENDPOINT,
                params={"query": query, "format": "JSON"},
                timeout=10
            )
            r.raise_for_status()
            data = r.json()
        except Exception as e:
            return {
                "scope_note": f"Error: {e}",
            }

        results = data.get("results", {}).get("bindings", [])

        scope_note = ""
        entry_terms = set()
        see_also_refs = set()
        broader_descs = set()

        for item in results:
            if not scope_note and "scopeNote" in item:
                scope_note = item["scopeNote"]["value"]


        return {
            "scope_note": scope_note,
        }

    def look_up_tool(self, term: str) -> Dict[str, Any]:
        """
            Standardize the term with MeSH vocabulary
            Args:
                term: The searched term to be standardized.
        """
        try:
            ui, label = self.top1_mesh_descriptor(term)
            details = self._get_details_sparql(ui)

            return {
                'Original term': term,
                'Standard Mesh term': label,
                'MeSH UI': ui,
                'scope_note': details['scope_note'],
            }
        except RuntimeError as e:
            return {'Original term': term, 'Error': str(e)}











