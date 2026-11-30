"""Błędy w tym samym formacie co wersja web: {"error": "komunikat po polsku"}.

Szczegóły techniczne (treść wyjątku, odpowiedź bazy albo modelu) trafiają tylko do logów
serwera, nigdy do przeglądarki.
"""

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

log = logging.getLogger("agent")


class ApiError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse({"error": exc.message}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"error": "Nieprawidłowe dane w zapytaniu."}, status_code=400)

    @app.exception_handler(HTTPException)
    async def _http_error(_: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse({"error": str(exc.detail)}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        log.error("Nieoczekiwany błąd w %s %s", request.method, request.url.path, exc_info=exc)
        return JSONResponse({"error": "Coś poszło nie tak po stronie serwera. Spróbuj ponownie."}, status_code=500)
