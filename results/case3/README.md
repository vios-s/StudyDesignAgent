# Case study III: SDA, ablations and baselines (5 runs each)

Research question given to the systems:

> Study the effect of liberal versus restrictive red blood cell (RBC) transfusion during early ICU care on mortality among patients with cardiovascular disease in Scotland.

Each system's final variable set is compared with the reference set: 14 variables defined by a clinical expert, from `evaluation/reference_dictionaries/case3.json`.

**How the sets are scored.** `evaluation/evaluate_harmonisation.py` uses the same judge for every system: GPT-5.4, 5 independent runs, with a pair accepted at 3 or more of 5 votes.

- **Recall** = matched reference variables / 14.
- **Precision** = matched reference variables / harmonised method variables.
  - Method variables that match the same reference variable count once.
  - Method variables that match nothing count one each.
- **F1** is computed from the run's recall and precision.

## Systems

| System | Folder | Input |
|---|---|---|
| **SDA** | `v1`–`v5` | Full pipeline: literature search and screening, variable extraction, DAG, minimal sufficient adjustment set (MSAS) plus selection variables, metadata matching |
| **Retrieval-matched baseline** | `ablation_literature_retrieval/v1`–`v5` | The GPT-5.4 baseline's prompt, plus the full texts of the studies SDA included in the paired run. HTML markup is removed and the paper order is shuffled. |
| **No-DAG ablation** | `ablation_no_dag/v1`–`v5` | SDA's DAG nodes (covariates) go straight to metadata matching, and every candidate found in the metadata is adjusted for. Selection variables are copied from the paired run. |
| **GPT-5.4 baseline** | `gpt54_baseline/v1`–`v5` | Research question and dataset name only. No literature, no metadata. |

The comparisons isolate one component each:
- retrieval-matched baseline vs GPT-5.4 baseline: the value of the literature;
- SDA vs retrieval-matched baseline: the value of structured extraction and the causal modules;
- SDA vs no-DAG ablation: the value of the DAG and MSAS step.

## Metadata

The DataLoch metadata are not public, so the metadata fields each variable was matched to (`metadata_columns`) are left out of the final variable sets and summaries. Each variable's match status (`metadata_match_status`, `match_status`) is kept.
