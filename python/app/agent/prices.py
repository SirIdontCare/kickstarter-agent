"""CENNIK MODELI do szacowania kosztów w /admin/dashboard (lekcja 11).

USD za 1 milion tokenów, z kart modeli na OpenRouter (stan z kursowej tabeli
MODELE_DO_CWICZEN.md, 2.11.2026). Ceny się zmieniają: to SZACUNEK, nie rachunek.
Model spoza listy = koszt nieznany. Ten sam cennik ma wersja web: web/agent/prices.ts.
"""

PRICES_USD_PER_MILLION: dict[str, tuple[float, float]] = {
    # model: (wejście, wyjście)
    "openai/gpt-6-luna": (0.10, 0.50),
    "google/gemini-3.8-flash": (0.75, 3.75),
    "openai/gpt-6.1-terra": (1.00, 5.00),
    "anthropic/claude-sonnet-5.5": (2.00, 10.00),
    "openai/text-embedding-3-small": (0.02, 0.0),
}


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float | None:
    """Szacowany koszt w USD albo None, gdy modelu nie ma w cenniku."""
    price = PRICES_USD_PER_MILLION.get(model)
    if price is None:
        return None
    return (input_tokens * price[0] + output_tokens * price[1]) / 1_000_000
