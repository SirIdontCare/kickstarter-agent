"""EMBEDDINGI przez OpenRouter (zgodne z API OpenAI: POST /api/v1/embeddings).

Embedding to lista 1536 liczb opisująca znaczenie tekstu. Ten sam model służy do zapisu
dokumentów bazy wiedzy i do pytań (EMBEDDING_MODEL_ID w config.py), inaczej liczby
nie byłyby porównywalne. Odpowiednik: embed/embedMany z AI SDK w web/lib/knowledge.ts.
"""

import os

import httpx

from .config import EMBEDDING_MODEL_ID

OPENROUTER_EMBEDDINGS_URL = "https://openrouter.ai/api/v1/embeddings"


class EmbeddingError(Exception):
    """Model embeddingów nie odpowiedział albo zwrócił niepełny wynik."""


async def embed_many(texts: list[str]) -> tuple[list[list[float]], int]:
    """Embeddingi dla listy tekstów (w tej samej kolejności) i liczba zużytych tokenów."""
    key = os.getenv("OPENROUTER_API_KEY")
    if not key:
        raise EmbeddingError("Brak OPENROUTER_API_KEY.")
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(
                OPENROUTER_EMBEDDINGS_URL,
                headers={"Authorization": f"Bearer {key}"},
                json={"model": EMBEDDING_MODEL_ID, "input": texts},
            )
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError) as error:
        raise EmbeddingError(str(error)) from error
    items = sorted(data.get("data") or [], key=lambda item: item.get("index", 0))
    vectors = [item["embedding"] for item in items]
    if len(vectors) != len(texts):
        raise EmbeddingError("Model embeddingów zwrócił niepełny wynik.")
    usage = data.get("usage") or {}
    return vectors, int(usage.get("prompt_tokens") or usage.get("total_tokens") or 0)


async def embed(text: str) -> list[float]:
    vectors, _ = await embed_many([text])
    return vectors[0]
