"""LEKKIE WIADOMOŚCI: zdjęcia i wygenerowane obrazy to setki kilobajtów, więc w historii rozmowy ich nie trzymamy.

Odpowiednik web/lib/messages.ts. Wiadomości są tu w formacie AI SDK (UIMessage) jako zwykłe
słowniki: tak przychodzą z przeglądarki i tak zapisujemy je w bazie (app/chats.py).
"""

from typing import Any

IMAGE_PLACEHOLDER = "[zdjęcie]"

UIMessageDict = dict[str, Any]


def strip_heavy_parts(messages: list[UIMessageDict], keep_last_files: bool) -> list[UIMessageDict]:
    """Lżejsza rozmowa: zdjęcia zastępujemy tekstem „[zdjęcie]”, a wygenerowane obrazy polem obraz: None.

    Zdjęcia z ostatniej wiadomości zostają, gdy keep_last_files=True (model ma je zobaczyć).
    Tak trzymamy rozmowy w bazie (app/chats.py) i tak liczymy ich rozmiar (routes/chat.py).
    Zwraca nową listę: wiadomości, które dostała funkcja, zostają bez zmian.
    """
    light: list[UIMessageDict] = []
    for index, message in enumerate(messages):
        keep_files = keep_last_files and index == len(messages) - 1 and message.get("role") == "user"
        parts = []
        for part in message.get("parts") or []:
            if not isinstance(part, dict):
                parts.append(part)
            elif part.get("type") == "file":
                parts.append(part if keep_files else {"type": "text", "text": IMAGE_PLACEHOLDER})
            elif part.get("type") == "tool-generuj_obraz" and isinstance(part.get("output"), dict) and part["output"].get("obraz"):
                parts.append({**part, "output": {**part["output"], "obraz": None}})
            else:
                parts.append(part)
        light.append({**message, "parts": parts})
    return light
