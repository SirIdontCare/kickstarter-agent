"""Generator obrazów z OpenRouter bez łączenia się z siecią: wynik i zapis zużycia (rodzaj "image").

Odpowiednik web/lib/images.ts: każde wywołanie zapisuje jeden wiersz usage_log, także po błędzie,
a nieudany zapis nie psuje narzędzia. Generator testowy (FakeImages) niczego nie zapisuje.
"""

from typing import Any

import httpx
import pytest

from app import limits
from app.agent.config import IMAGE_MODEL_ID
from app.agent.images import IMAGE_ERROR, OpenRouterImages

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def usage(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []

    async def fake_log_usage(_db: object, **entry: Any) -> None:
        rows.append(entry)

    monkeypatch.setattr(limits, "log_usage", fake_log_usage)
    return rows


async def test_nieudane_generowanie_i_tak_zapisuje_zuzycie(monkeypatch: pytest.MonkeyPatch, usage: list[dict[str, Any]]) -> None:
    async def broken(_self: OpenRouterImages, _prompt: str) -> dict[str, Any]:
        raise httpx.ConnectError("model obrazów nie odpowiada: secret details")

    monkeypatch.setattr(OpenRouterImages, "_request", broken)
    result = await OpenRouterImages(db=object()).generate("logo")  # type: ignore[arg-type]
    assert result == {"obraz": None, "blad": IMAGE_ERROR}
    assert usage == [{"kind": "image", "model": IMAGE_MODEL_ID, "input_tokens": 0, "output_tokens": 0}]


async def test_udane_generowanie_zwraca_obraz_i_tokeny(monkeypatch: pytest.MonkeyPatch, usage: list[dict[str, Any]]) -> None:
    async def ok(_self: OpenRouterImages, _prompt: str) -> dict[str, Any]:
        return {
            "choices": [{"message": {"images": [{"image_url": {"url": "data:image/png;base64,AAAA"}}]}}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 1290},
        }

    monkeypatch.setattr(OpenRouterImages, "_request", ok)
    result = await OpenRouterImages(db=object()).generate("logo")  # type: ignore[arg-type]
    assert result == {"obraz": "data:image/png;base64,AAAA"}
    assert usage == [{"kind": "image", "model": IMAGE_MODEL_ID, "input_tokens": 12, "output_tokens": 1290}]


async def test_odpowiedz_bez_obrazu_to_blad(monkeypatch: pytest.MonkeyPatch, usage: list[dict[str, Any]]) -> None:
    async def text_only(_self: OpenRouterImages, _prompt: str) -> dict[str, Any]:
        return {"choices": [{"message": {"content": "Nie umiem rysować."}}], "usage": {"prompt_tokens": 5}}

    monkeypatch.setattr(OpenRouterImages, "_request", text_only)
    result = await OpenRouterImages(db=object()).generate("logo")  # type: ignore[arg-type]
    assert result["obraz"] is None and result["blad"] == IMAGE_ERROR
    assert usage == [{"kind": "image", "model": IMAGE_MODEL_ID, "input_tokens": 5, "output_tokens": 0}]


async def test_nieudany_zapis_zuzycia_nie_psuje_narzedzia(monkeypatch: pytest.MonkeyPatch) -> None:
    async def ok(_self: OpenRouterImages, _prompt: str) -> dict[str, Any]:
        return {"choices": [{"message": {"images": [{"image_url": {"url": "data:image/png;base64,AAAA"}}]}}]}

    async def broken_log(_db: object, **_entry: Any) -> None:
        raise RuntimeError("permission denied for table usage_log")

    monkeypatch.setattr(OpenRouterImages, "_request", ok)
    monkeypatch.setattr(limits, "log_usage", broken_log)
    result = await OpenRouterImages(db=object()).generate("logo")  # type: ignore[arg-type]
    assert result == {"obraz": "data:image/png;base64,AAAA"}
