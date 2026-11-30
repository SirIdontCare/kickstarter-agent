# Architektura: [nazwa agenta]

## Stack
Buduję w [stack], ponieważ [powód].

## Kształt
[Kto steruje: gdzie decyduje model, gdzie kod.]

## Droga jednego zadania
```mermaid
flowchart LR
  A[Wejście] --> B{Agent: wybór narzędzia}
  B -->|narzędzie| C[Wynik narzędzia]
  C --> B
  B -->|limit kroków| D[Wynik w ustalonych polach]
  D --> E[Sprawdzenie kodem]
  E --> F[Człowiek zatwierdza]
```

## Narzędzia (tak, jak zobaczy je model)

### `nazwa_narzedzia`
- **Kiedy użyć:** 
- **Wejście:** 
- **Wynik przy powodzeniu:** 
- **Wynik przy braku wyników:** 
- **Wynik przy błędzie:** 

## Kontekst (co model widzi)

| Element | Limit | Uwagi |
|---|---|---|
| Instrukcje | | |
| Historia rozmowy | | |
| Wyniki narzędzi | | |

Koszt najdłuższego scenariusza (szacunek): 

## Modele

| Zadanie | Model | Dlaczego |
|---|---|---|

## Decyzje

### ADR-1: [tytuł]
- **Decyzja:** 
- **Alternatywy:** 
- **Powód:** 
- **Konsekwencje:** 
