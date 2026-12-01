"""LEKKIE WIADOMOŚCI: zdjęcia i wygenerowane obrazy to setki kilobajtów, więc w historii rozmowy ich nie trzymamy.

Odpowiednik web/lib/messages.ts. Wiadomości są tu w formacie AI SDK (UIMessage) jako zwykłe
słowniki: tak przychodzą z przeglądarki i tak zapisujemy je w bazie (app/chats.py).
"""

from typing import Any

IMAGE_PLACEHOLDER = "[zdjęcie]"

UIMessageDict = dict[str, Any]


def last_user_index(messages: list[UIMessageDict]) -> int:
    """Numer ostatniej wiadomości użytkownika albo -1."""
    for index in range(len(messages) - 1, -1, -1):
        if messages[index].get("role") == "user":
            return index
    return -1


def strip_heavy_parts(messages: list[UIMessageDict], keep_last_files: bool) -> list[UIMessageDict]:
    """Lżejsza rozmowa: zdjęcia zastępujemy tekstem „[zdjęcie]”, a wygenerowane obrazy polem obraz: None.

    Gdy keep_last_files=True, zdjęcia z ostatniej wiadomości użytkownika zostają (model ma je zobaczyć,
    także gdy rozmowa wraca po kliknięciu "Zatwierdź" i ostatnia wiadomość jest od agenta).
    Tak trzymamy rozmowy w bazie (app/chats.py) i tak liczymy ich rozmiar (routes/chat.py).
    Zwraca nową listę: wiadomości, które dostała funkcja, zostają bez zmian.
    """
    keep_index = last_user_index(messages) if keep_last_files else -1
    light: list[UIMessageDict] = []
    for index, message in enumerate(messages):
        parts = []
        for part in message.get("parts") or []:
            if not isinstance(part, dict):
                parts.append(part)
            elif part.get("type") == "file":
                parts.append(part if index == keep_index else {"type": "text", "text": IMAGE_PLACEHOLDER})
            elif part.get("type") == "tool-generuj_obraz" and isinstance(part.get("output"), dict) and part["output"].get("obraz"):
                parts.append({**part, "output": {**part["output"], "obraz": None}})
            else:
                parts.append(part)
        light.append({**message, "parts": parts})
    return light
