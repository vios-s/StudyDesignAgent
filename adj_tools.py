import json
import os
import re
from pathlib import Path

import networkx as nx
import numpy as np
from camel.agents import ChatAgent
from dotenv import load_dotenv
from tigramite.causal_effects import CausalEffects

from utils import create_model, parse_peco_json, extract_peco_values
from prompts.adjustment_process import _eligibility_selection_system_prompt, _eligibility_selection_user_prompt

load_dotenv()


def _create_selection_model():
    return create_model("openai/gpt-5.4", {"temperature": 0.0, "max_tokens": 2048})



def default_adjustment_output_path(dag_nodes_file: str) -> str:
    return str(
        Path(dag_nodes_file).with_name(
            Path(dag_nodes_file).stem + "_adjustment_metadata_match_input.json"
        )
    )


def _build_graph(edges: list, treatment: str, outcome: str):
    """Return (all_nodes, node_to_idx, tigramite graph matrix, networkx DiGraph)."""
    all_nodes = sorted(
        set(e["from"] for e in edges).union(e["to"] for e in edges) | {treatment, outcome}
    )
    node_to_idx = {node: i for i, node in enumerate(all_nodes)}

    n = len(all_nodes)
    graph_matrix = np.full((n, n), "", dtype="<U3")

    for edge in edges:
        i = node_to_idx[edge["from"]]
        j = node_to_idx[edge["to"]]
        graph_matrix[i, j] = "-->"
        graph_matrix[j, i] = "<--"

    G = nx.DiGraph()
    G.add_nodes_from(all_nodes)
    for edge in edges:
        G.add_edge(edge["from"], edge["to"])

    return all_nodes, node_to_idx, graph_matrix, G


def find_causal_adjustment_set(edges: list, treatment: str, outcome: str,
                               hidden_variables: list = None):
    """
    Optimal minimal adjustment set via tigramite.
    Returns a list of variable names, or None if no valid adjustment set exists
    (e.g. a required confounder is hidden).
    """
    hidden_variables = list(hidden_variables or [])
    all_nodes, node_to_idx, graph_matrix, _ = _build_graph(edges, treatment, outcome)

    X = [(node_to_idx[treatment], 0)]
    Y = [(node_to_idx[outcome], 0)]
    H = [(node_to_idx[h], 0) for h in hidden_variables if h in node_to_idx]

    ce = CausalEffects(
        graph=graph_matrix,
        graph_type="dag",
        X=X,
        Y=Y,
        hidden_variables=H,
    )

    opt_set_indices = ce._get_adjust_set(minimize=True)
    if opt_set_indices is False or opt_set_indices is None:
        return None
    return [all_nodes[i[0]] for i in opt_set_indices]


def select_eligibility_variables(dag_nodes: list, edges: list, peco: dict,
                                 treatment: str, outcome: str,
                                 hidden_variables: list = None) -> tuple[list, list]:
    """LLM gives one selection variable per PECO population concept (a group_id of the population items in
    peco["population_items"]): a DAG node that states the concept, or a new variable when none does.
    Returns (selection variables, new variable nodes)."""
    hidden_variables = list(hidden_variables or [])
    _, _, _, G = _build_graph(edges, treatment, outcome)

    # Descendants of the treatment (mediators, post-treatment variables) are never adjusted for
    treatment_descendants = nx.descendants(G, treatment) if treatment in G else set()

    forbidden = treatment_descendants | {treatment, outcome}

    # Candidates: DAG nodes other than the anchors and the treatment's descendants
    candidate_selection_vars = [
        node["variable"]
        for node in dag_nodes
        if not {"treatment", "outcome"} & set(node.get("roles", []))
        and node["variable"] not in forbidden
        and node["variable"] not in hidden_variables
    ]
    population_items = peco.get("population_items") or []
    print(f"\nPopulation items: {[(i.get('group_id'), i.get('standard_mesh_term') or i.get('raw_term')) for i in population_items]}")
    print(f"Candidate selection variables: {len(candidate_selection_vars)} DAG nodes")
    if not population_items:
        return [], []

    # variable name -> (knowledge_card, first source passage)
    _node_evidence = {}
    for node in dag_nodes:
        name = node.get("variable", "")
        kc = (node.get("knowledge_card", "") or "").strip()
        passages = node.get("source_passages", []) or []
        first_passage = ""
        if isinstance(passages, list) and passages:
            first_passage = str(passages[0]).strip()
        elif isinstance(passages, str):
            first_passage = passages.strip()
        _node_evidence[name] = (kc[:300], first_passage[:400])

    def _format_candidate(v: str) -> str:
        kc, passage = _node_evidence.get(v, ("", ""))
        lines = [f"  - {v}"]
        if kc:
            lines.append(f"      knowledge_card: {kc}")
        if passage:
            lines.append(f"      evidence: {passage}")
        return "\n".join(lines)

    # token_limit: older CAMEL versions take max_tokens (the output cap) as the context limit and
    # truncate the candidate list; CAMEL 0.2.80 ignores it
    agent = ChatAgent(system_message=_eligibility_selection_system_prompt(), model=_create_selection_model(),
                      token_limit=100000)

    prompt = _eligibility_selection_user_prompt(
        peco, "\n".join(_format_candidate(v) for v in candidate_selection_vars)
    )

    response = agent.step(prompt)
    content = response.msgs[0].content.strip()

    match = re.search(r"\{.*\}", content, re.DOTALL)
    entries = []
    if match:
        try:
            entries = json.loads(match.group()).get("selection_variables", []) or []
        except (json.JSONDecodeError, AttributeError):
            pass

    # A candidate name is used as given; any other name is a new variable for its population concept
    eligibility_vars, new_nodes = [], []
    # DAG nodes kept out of the candidates (anchors, treatment descendants, hidden) are not new variables
    excluded = (forbidden | set(hidden_variables) | {node["variable"] for node in dag_nodes}) \
        - set(candidate_selection_vars)
    print(f"\nSelection variables, one per population concept:")
    for entry in entries:
        name = str(entry.get("variable") or "").strip() if isinstance(entry, dict) else ""
        if not name or name in eligibility_vars:
            continue
        if name in excluded:
            print(f"  - {entry.get('concept')} → {name} rejected: the treatment, the outcome, "
                  f"a descendant of the treatment or a hidden variable")
            continue
        eligibility_vars.append(name)
        is_new = name not in candidate_selection_vars
        if is_new:
            new_nodes.append({
                "variable": name,
                "roles": ["selection_variable"],
                "knowledge_card": str(entry.get("knowledge_card") or "").strip(),
                "children": [],
                "population_concept": str(entry.get("concept") or ""),
            })
        print(f"  - {entry.get('concept')} → {name}{' (new)' if is_new else ''}")
    return eligibility_vars, new_nodes


def build_metadata_match_nodes(adjustment_vars: list, eligibility_vars: list,
                               dag_nodes: list) -> list:
    """Combine adjustment + eligibility variables into metadata_match.py input nodes.

    Both kinds are controlled for (by adjustment or by restricting the cohort) and form one set.
    "design_roles" says why each variable is in it: "confounder" (in the minimal adjustment set),
    "selection" (defines the cohort), or both.
    """
    adjustment_var_set, eligibility_var_set = set(adjustment_vars), set(eligibility_vars)
    combined = list(dict.fromkeys(list(adjustment_vars) + list(eligibility_vars)))  # dedup, preserve order

    dag_node_by_name = {
        str(node.get("variable", "")).strip(): node
        for node in dag_nodes
        if str(node.get("variable", "")).strip()
    }

    metadata_match_nodes = []
    for variable in combined:
        source_node = dag_node_by_name.get(variable)
        if source_node:
            node_out = dict(source_node)
            roles = list(node_out.get("roles", []) or [])
        else:
            # Node present in the edges but absent from the node file; metadata_match.py only needs these fields
            node_out = {
                "variable": variable,
                "roles": [],
                "knowledge_card": (
                    "Selected by the adjustment-set tool. No original DAG node "
                    "metadata was found for this variable."
                ),
                "children": [],
            }
            roles = []

        if variable in adjustment_var_set and "covariate" not in roles:
            roles.append("covariate")
        if variable in eligibility_var_set and variable not in adjustment_var_set:
            roles = [role for role in roles if role != "covariate"]
        if variable in eligibility_var_set and "selection_variable" not in roles:
            roles.append("selection_variable")

        node_out["roles"] = roles
        node_out["design_roles"] = (["confounder"] if variable in adjustment_var_set else []) + \
                                   (["selection"] if variable in eligibility_var_set else [])
        metadata_match_nodes.append(node_out)
    return metadata_match_nodes


def print_adjustment_summary(adjustment_vars: list, eligibility_vars: list) -> None:
    combined = list(dict.fromkeys(list(adjustment_vars) + list(eligibility_vars)))
    print("\n" + "="*60)
    print("FINAL ADJUSTMENT VARIABLES")
    print("="*60)
    print(f"\n  Adjustment set  ({len(combined)}; adj = minimal adjustment set, sel = cohort selection):")
    for v in combined:
        marker = "+".join(["adj"] * (v in adjustment_vars) + ["sel"] * (v in eligibility_vars))
        print(f"    [{marker}]  {v}")


def save_metadata_match_nodes(nodes: list, out_path: str) -> str:
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(nodes, f, indent=2, ensure_ascii=False)
    print(f"\nSaved metadata_match input ({len(nodes)} nodes): {out_path}")
    return str(out_path)


def compute_adjustment_set(
    dag_nodes_file: str,
    dag_edges_file: str,
    peco: dict,
    treatment: str,
    outcome: str,
    hidden_variables: list = None,
    out_path: str = None,
) -> dict:
    """
    Compute the optimal minimal adjustment set from a DAG, add LLM-selected
    eligibility variables, and save them as one set in metadata_match.py input format.
    A variable can be in both lists (e.g. a confounder the cohort is also restricted on).

    Args:
        peco: flattened PECO values {population, exposure, comparison, outcome} (output of
              utils.extract_peco_values) and "population_items" (the PECO's population list)

    Returns:
        {"adjustment_set", "identifiable", "assumptions", "eligibility_variables", "selection_nodes", "combined",
        "output_path"}; selection_nodes are the selection variables that are not DAG nodes. When no valid
        adjustment set exists, identifiable is False, adjustment_set is empty and assumptions states it.
    """
    hidden_variables = list(hidden_variables or [])
    out_path = out_path or default_adjustment_output_path(dag_nodes_file)

    with open(dag_edges_file, encoding="utf-8") as f:
        edges = json.load(f)

    with open(dag_nodes_file, encoding="utf-8") as f:
        dag_nodes = json.load(f)

    _, _, _, G = _build_graph(edges, treatment, outcome)
    node_names = set(G) | {node.get("variable") for node in dag_nodes}
    unmatched_hidden = [h for h in hidden_variables if h not in node_names]
    if unmatched_hidden:
        print(f"⚠️  Hidden variables that match no DAG node (names are matched exactly) "
              f"and have no effect: {unmatched_hidden}")
    unconnected = [n for n in dict.fromkeys((treatment, outcome)) if G.degree(n) == 0]
    if unconnected:
        print(f"⚠️  No edge of the DAG touches {unconnected}: the graph is degenerate, "
              f"and an empty adjustment set is reported as valid for it")
    elif not nx.has_path(G, treatment, outcome):
        print(f"⚠️  The DAG has no directed path from '{treatment}' to '{outcome}': the graph is degenerate, "
              f"and the adjustment set is computed for a treatment without an effect on the outcome")

    # Optimal minimal adjustment set (tigramite)
    adj_names = find_causal_adjustment_set(edges, treatment, outcome, hidden_variables)
    identifiable = adj_names is not None
    adj_names = adj_names or []
    print("Optimal minimal adjustment set:", adj_names if identifiable else "none (no valid adjustment set)")
    assumptions = []
    if not identifiable:
        note = (f"No valid adjustment set exists: under this DAG"
                + (f" with hidden variables {hidden_variables}" if hidden_variables else "")
                + f", confounding between '{treatment}' and '{outcome}' cannot be controlled by adjustment. "
                  f"The adjustment set is empty because no valid set exists, not because none is needed.")
        assumptions.append({"variable": None, "type": "no_valid_adjustment_set", "assumption": note})
        print(f"⚠️  {note}")

    # One selection variable per population concept (LLM)
    eligibility_vars, selection_nodes = select_eligibility_variables(
        dag_nodes, edges, peco, treatment, outcome, hidden_variables
    )

    adjustment_vars = adj_names
    combined = list(dict.fromkeys(adjustment_vars + eligibility_vars))  # dedup, preserve order
    print_adjustment_summary(adjustment_vars, eligibility_vars)

    # Save in metadata_match.py input format
    nodes = build_metadata_match_nodes(adjustment_vars, eligibility_vars, dag_nodes + selection_nodes)
    out_path = save_metadata_match_nodes(nodes, out_path)

    return {
        "adjustment_set": adjustment_vars,
        "identifiable": identifiable,
        "assumptions": assumptions,
        "eligibility_variables": eligibility_vars,
        "selection_nodes": selection_nodes,
        "combined": combined,
        "output_path": out_path,
    }


if __name__ == "__main__":
    # PECO + study settings
    peco_elements_json = ""


    peco_elements = parse_peco_json(peco_elements_json)
    peco          = extract_peco_values(peco_elements)   # {population, exposure, comparison, outcome}

    treatment = ""
    outcome   = ""
    hidden_variables = []

    dag_edges_file = ""
    dag_nodes_file = ""
    metadata_match_nodes_file = str(
        Path(dag_nodes_file).with_name(
            Path(dag_nodes_file).stem + "_adjustment_metadata_match_input.json"
        )
    )

    compute_adjustment_set(
        dag_nodes_file=dag_nodes_file,
        dag_edges_file=dag_edges_file,
        peco=peco,
        treatment=treatment,
        outcome=outcome,
        hidden_variables=hidden_variables,
        out_path=metadata_match_nodes_file,
    )
