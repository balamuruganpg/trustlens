"""TrustLens HTTP API."""

import json
import math
import os
import sqlite3
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import asdict
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Annotated, Any, Literal, TypeVar

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import (
    BaseModel,
    BeforeValidator,
    Field,
    StrictInt,
    ValidationError,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from . import demo_data, engines, evasion
from .compare import Comparison, compare_scores
from .db import (
    MAX_SQLITE_INTEGER,
    ClauseParentRejected,
    Database,
    DatabaseBusy,
    DatabaseFailure,
    ParentScanNotFound,
    Table,
)
from .file_references import InvalidFileReference
from .insights import Overview, overview

DEFAULT_DB = Path(__file__).resolve().parents[1] / "trustlens.db"


def _require_unicode_scalar(value: str, field: str) -> str:
    # JSON decoding combines a well-formed surrogate pair into one scalar.
    # A code unit still in this range is unpaired and cannot be encoded as UTF-8.
    if any("\ud800" <= character <= "\udfff" for character in value):
        raise ValueError(f"{field} contains an unpaired Unicode surrogate")
    return value


def _reject_nested_surrogates(value: object, field: str) -> None:
    pending: list[object] = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, str):
            _require_unicode_scalar(item, field)
        elif isinstance(item, dict):
            pending.extend(item.keys())
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    db = Database(Path(os.environ.get("TRUSTLENS_DB", DEFAULT_DB)).expanduser())
    db.initialize()
    application.state.db = db
    yield


app = FastAPI(title="TrustLens", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?",
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


class _ApiHeadAsGet:
    """Answer HEAD on an `/api` path exactly like GET, minus the body.

    FastAPI's GET routes do not accept HEAD, so the `/api/{path}` catch-all
    used to win and every documented GET route answered HEAD with 404. The
    status and headers (including `content-length`) are GET's; unknown
    `/api` paths still get GET's JSON 404.
    """

    def __init__(self, application: Any) -> None:
        self.app = application

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        path = scope.get("path", "") if scope["type"] == "http" else ""
        if scope["type"] != "http" or scope["method"] != "HEAD" or not (
            path == "/api" or path.startswith("/api/")
        ):
            await self.app(scope, receive, send)
            return

        async def send_without_body(message: Any) -> None:
            if message["type"] == "http.response.body":
                message = {**message, "body": b""}
            await send(message)

        await self.app({**scope, "method": "GET"}, receive, send_without_body)


app.add_middleware(_ApiHeadAsGet)


class PromptRequest(BaseModel):
    text: str
    # Set only when this string is one clause of an existing case scan.
    parent_id: StrictInt | None = None

    @field_validator("text")
    @classmethod
    def require_nonblank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("text must contain non-whitespace characters")
        return text

    @field_validator("text")
    @classmethod
    def require_unicode_text(cls, text: str) -> str:
        return _require_unicode_scalar(text, "text")


class TraceStep(BaseModel):
    tool: str
    args: dict[str, Any]
    result: str

    @field_validator("args")
    @classmethod
    def require_finite_numbers(cls, args: dict[str, Any]) -> dict[str, Any]:
        pending: list[Any] = [args]
        while pending:
            value = pending.pop()
            if isinstance(value, dict):
                pending.extend(value.values())
            elif isinstance(value, list):
                pending.extend(value)
            elif isinstance(value, float) and not math.isfinite(value):
                raise ValueError("trace arguments must contain only finite JSON numbers")
        return args

    @field_validator("tool")
    @classmethod
    def require_unicode_tool(cls, tool: str) -> str:
        return _require_unicode_scalar(tool, "tool")

    @field_validator("result")
    @classmethod
    def require_unicode_result(cls, result: str) -> str:
        return _require_unicode_scalar(result, "result")

    @field_validator("args")
    @classmethod
    def require_unicode_arguments(cls, args: dict[str, Any]) -> dict[str, Any]:
        _reject_nested_surrogates(args, "args")
        return args


class TraceInput(BaseModel):
    trace_id: str
    steps: list[TraceStep]

    @field_validator("trace_id")
    @classmethod
    def require_unicode_label(cls, label: str) -> str:
        return _require_unicode_scalar(label, "trace_id")


class TraceRequest(BaseModel):
    trace: TraceInput


FiniteNumber = Annotated[float, Field(strict=True, allow_inf_nan=False)]


def _json_decimal(token: str) -> Decimal | float:
    try:
        return Decimal(token)
    except InvalidOperation:
        # Decimal has its own exponent limits. Keep normal JSON float handling there.
        return float(token)


class _CompareJSONRequest(Request):
    async def json(self) -> Any:
        if not hasattr(self, "_json"):
            self._json = json.loads(await self.body(), parse_float=_json_decimal)
        return self._json


class _CompareRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            return await handler(_CompareJSONRequest(request.scope, request.receive))

        return handle


def _require_numeric_alpha(value: object) -> object:
    if isinstance(value, bool) or not isinstance(value, (Decimal, int, float)):
        raise PydanticCustomError("float_type", "Input should be a valid number")
    return value


AlphaNumber = Annotated[float, Field(gt=0, lt=1)]


class CompareRequest(BaseModel):
    baseline: Annotated[list[FiniteNumber], Field(min_length=2)]
    candidate: Annotated[list[FiniteNumber], Field(min_length=2)]
    alpha: Annotated[
        Decimal,
        Field(gt=0, lt=1),
        BeforeValidator(_require_numeric_alpha, json_schema_input_type=AlphaNumber),
    ] = Field(default=0.05, validate_default=True)

    @field_validator("alpha")
    @classmethod
    def require_positive_float_range(cls, alpha: Decimal) -> Decimal:
        # Keep the previous lower limit. Converting a tiny exponent to a Fraction
        # otherwise allocates a denominator whose size is controlled by the exponent.
        if not float(alpha):
            raise ValueError("alpha must be greater than zero at float precision")
        return alpha

    @model_validator(mode="after")
    def require_equal_lengths(self) -> "CompareRequest":
        if len(self.baseline) != len(self.candidate):
            raise ValueError("baseline and candidate must have equal lengths")
        return self


class Analysis(BaseModel):
    id: int
    score: float
    flagged: bool
    categories: list[str]
    signals: list[str]
    created_at: str


class Scan(Analysis):
    text: str
    kind: Literal["case", "clause"]
    parent_id: int | None = None


class Trace(Analysis):
    trace_id: str
    steps: list[engines.StepAnnotation]


class ScanList(BaseModel):
    items: list[Scan]


class TraceList(BaseModel):
    items: list[Trace]


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
    # Pydantic includes the offending input, which may be NaN or Infinity
    # and therefore cannot be serialized as JSON in the error response.
    return JSONResponse(
        status_code=422,
        content={
            "detail": [
                {key: item[key] for key in ("loc", "msg", "type")} for item in error.errors()
            ]
        },
    )


@app.exception_handler(engines.EngineUnavailable)
async def engine_unavailable(_: Request, error: engines.EngineUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(error)})


@app.exception_handler(InvalidFileReference)
async def invalid_file_reference(_: Request, error: InvalidFileReference) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": str(error)})


@app.exception_handler(engines.TraceTooDeep)
async def trace_too_deep(_: Request, error: engines.TraceTooDeep) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": str(error)})


def _database_error(status: int, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"detail": detail})


@app.exception_handler(DatabaseBusy)
async def database_busy(_: Request, error: DatabaseBusy) -> JSONResponse:
    return _database_error(503, "Database is locked")


@app.exception_handler(DatabaseFailure)
async def database_failure(_: Request, error: DatabaseFailure) -> JSONResponse:
    return _database_error(500, "Database error")


@app.exception_handler(demo_data.DemoDataError)
async def demo_data_error(_: Request, error: demo_data.DemoDataError) -> JSONResponse:
    return JSONResponse(status_code=500, content={"detail": f"Demo data error: {error}"})


@app.exception_handler(sqlite3.Error)
async def sqlite_error(_: Request, error: sqlite3.Error) -> JSONResponse:
    # Backstop for a driver error that escaped the database helper.
    message = str(error).lower()
    if "locked" in message or "busy" in message:
        return _database_error(503, "Database is locked")
    return _database_error(500, "Database error")


def get_database(request: Request) -> Database:
    return request.app.state.db


DB = Annotated[Database, Depends(get_database)]


def _parse_url_integer(value: object) -> object:
    # Decode path and query text before applying the same strict type as JSON ids.
    if not isinstance(value, str):
        return value
    text = value.strip()
    if text.isascii():
        try:
            return int(text)
        except ValueError:
            pass
    raise PydanticCustomError(
        "int_parsing",
        "Input should be a valid integer, unable to parse string as an integer",
    )


URLInteger = Annotated[StrictInt, BeforeValidator(_parse_url_integer)]
Limit = Annotated[URLInteger, Query(ge=0, le=MAX_SQLITE_INTEGER)]


_Stored = TypeVar("_Stored", bound=BaseModel)


def _from_storage(model: type[_Stored], stored: object) -> _Stored:
    """Validate a response built from stored rows.

    A row that no longer matches its model was corrupted outside the API, so it
    is a database failure (JSON 500), not an unhandled validation error.
    """
    try:
        return model.model_validate(stored)
    except ValidationError as exc:
        raise DatabaseFailure("Database error") from exc


def _get_or_404(db: Database, table: Table, row_id: int) -> dict[str, Any]:
    result = db.get(table, row_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Record not found")
    return result


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "engines": engines.available()}


@app.post("/api/scan")
def scan_prompt(body: PromptRequest, db: DB) -> Scan:
    result = asdict(engines.scan_prompt(body.text))
    try:
        stored = db.insert("scans", body.model_dump(), result, parent_id=body.parent_id)
    except ParentScanNotFound as exc:
        raise HTTPException(status_code=404, detail="Record not found") from exc
    except ClauseParentRejected as exc:
        raise HTTPException(
            status_code=422, detail="parent_id must reference a case scan"
        ) from exc
    return Scan.model_validate(stored)


@app.get("/api/scans")
def list_scans(db: DB, limit: Limit = 50) -> ScanList:
    return _from_storage(ScanList, {"items": db.list("scans", limit)})


@app.get("/api/scans/{id}")
def get_scan(id: URLInteger, db: DB) -> Scan:
    return _from_storage(Scan, _get_or_404(db, "scans", id))


@app.post("/api/traces")
def scan_trace(body: TraceRequest, db: DB) -> Trace:
    trace = body.trace.model_dump()
    report = engines.scan_trace(trace, [step.tool for step in body.trace.steps])
    result = {"trace_id": body.trace.trace_id, **asdict(report)}
    return Trace.model_validate(db.insert("traces", {"trace": trace}, result))


@app.get("/api/traces")
def list_traces(db: DB, limit: Limit = 50) -> TraceList:
    return _from_storage(TraceList, {"items": db.list("traces", limit)})


@app.get("/api/traces/{id}")
def get_trace(id: URLInteger, db: DB) -> Trace:
    return _from_storage(Trace, _get_or_404(db, "traces", id))


_compare_router = APIRouter(route_class=_CompareRoute)


@_compare_router.post("/api/compare")
def compare(body: CompareRequest) -> Comparison:
    try:
        return compare_scores(body.baseline, body.candidate, body.alpha)
    except OverflowError as exc:
        raise HTTPException(status_code=422, detail="Comparison exceeds the finite float range") from exc


app.include_router(_compare_router)


@app.get("/api/insights/overview")
def get_overview(db: DB) -> Overview:
    return overview(db)


@app.get("/api/demo/prompts")
def demo_prompts() -> list[dict[str, Any]]:
    return demo_data.prompts()


@app.get("/api/demo/traces")
def demo_traces() -> list[dict[str, Any]]:
    return demo_data.traces()


@app.post("/api/evasion/specimens")
def evasion_specimens(body: PromptRequest) -> evasion.Specimens:
    """Scan one text and a variant from each local mutation operator."""
    return evasion.specimens(body.text)


@app.get("/api/evasion/ledger")
def evasion_ledger() -> evasion.Ledger:
    """Measure bypasses on the shipped demo prompts."""
    return evasion.ledger()


@app.api_route(
    "/api/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    include_in_schema=False,
)
def unmatched_api(path: str) -> None:
    # Registered after the real /api routes. Keeps an unknown /api path on
    # FastAPI's JSON 404 when the frontend mount below is active.
    raise HTTPException(status_code=404, detail="Not Found")


# Built Inspection Theater. Registered only when `web/dist` exists, so a
# source checkout without a production build stays API-only. `app.frontend`
# is lower priority than the `/api` routes above.
_FRONTEND_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"
if _FRONTEND_DIST.is_dir():
    app.frontend("/", directory=_FRONTEND_DIST)

    @app.exception_handler(404)
    def spa_fallback(request: Request, exc: HTTPException) -> Response:
        # Unknown /api paths keep the JSON 404; any other unmatched GET (or
        # HEAD) is a client-side route and gets the app shell. Other methods
        # on an unmatched path stay a JSON 404.
        if request.url.path.startswith("/api") or request.method not in ("GET", "HEAD"):
            return JSONResponse(status_code=404, content={"detail": "Not Found"})
        return FileResponse(_FRONTEND_DIST / "index.html")
