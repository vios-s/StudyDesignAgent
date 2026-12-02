"""
Embedding-based blocking for variable deduplication.

Variables are embedded, then grouped by average-linkage agglomerative clustering
into small candidate blocks. Each block is deduplicated by the LLM on its own,
so the LLM compares a few dozen related variables instead of the whole list.
"""

import os
from typing import List

import numpy as np
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

# Defaults to OpenRouter like the rest of the pipeline; override with EMBEDDING_* env vars
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "openai/text-embedding-3-small")


def embed_texts(texts: List[str], model: str = EMBEDDING_MODEL, batch_size: int = 256) -> np.ndarray:
    """Return L2-normalised embeddings, one row per text."""
    client = OpenAI(
        api_key=os.getenv("EMBEDDING_API_KEY") or os.getenv("OPENROUTER_API_KEY"),
        base_url=os.getenv("EMBEDDING_BASE_URL", "https://openrouter.ai/api/v1"),
    )
    vectors = []
    for start in range(0, len(texts), batch_size):
        response = client.embeddings.create(model=model, input=texts[start:start + batch_size])
        vectors.extend(item.embedding for item in sorted(response.data, key=lambda d: d.index))
    emb = np.asarray(vectors, dtype=np.float32)
    return emb / np.linalg.norm(emb, axis=1, keepdims=True)


def average_linkage_blocks(sim: np.ndarray, threshold: float, max_block_size: int) -> List[List[int]]:
    """
    Agglomerative clustering with average linkage on a cosine-similarity matrix.

    Repeatedly merges the two clusters with the highest average pairwise similarity,
    stopping when that similarity falls below `threshold`. Merges that would exceed
    `max_block_size` are skipped, so no block grows too large for one LLM call.
    Average linkage (rather than single linkage) prevents chaining A~B~C~D into one
    giant block when A and D are unrelated.
    """
    n = sim.shape[0]
    clusters = {i: [i] for i in range(n)}
    link = sim.astype(np.float64).copy()
    np.fill_diagonal(link, -np.inf)
    active = np.ones(n, dtype=bool)

    while True:
        masked = np.where(active[:, None] & active[None, :], link, -np.inf)
        i, j = np.unravel_index(np.argmax(masked), masked.shape)
        if masked[i, j] < threshold:
            break
        size_i, size_j = len(clusters[i]), len(clusters[j])
        if size_i + size_j > max_block_size:
            link[i, j] = link[j, i] = -np.inf
            continue
        # Lance-Williams update for average linkage; cluster j is folded into i
        link[i, :] = (size_i * link[i, :] + size_j * link[j, :]) / (size_i + size_j)
        link[:, i] = link[i, :]
        link[i, i] = -np.inf
        clusters[i].extend(clusters.pop(j))
        active[j] = False

    return sorted((sorted(members) for members in clusters.values()), key=lambda b: b[0])
