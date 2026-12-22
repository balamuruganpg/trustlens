"""SQLite storage for submitted prompts and agent traces."""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from decimal import ROUND_FLOOR, Context, Decimal
from pathlib import Path
from typing import Any, Literal

Table = Literal["scans", "traces"]
MAX_SQLITE_INTEGER = 2**63 - 1
MIN_SQLITE_INTEGER = -(2**63)
# Wait this long for a writer to finish, then fail the request as JSON.
# WAL keeps readers off that wait in the common case.
BUSY_TIMEOUT_SECONDS = 5.0
BUSY_TIMEOUT_MS = int(BUSY_TIMEOUT_SECONDS * 1000)
CASE_KIND = "case"
CLAUSE_KIND = "clause"
_CLOCK = r"\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?"
_WHOLE_NUMERIC_OFFSET = r"[+-]\d{2}(?::?\d{2}){0,2}"
_NUMERIC_OFFSET = rf"{_WHOLE_NUMERIC_OFFSET}(?:[.,]\d+)?"
_TIMESTAMP_WHITESPACE = r"[\s\ufeff]"
_TIMESTAMP_EDGE_WHITESPACE = re.compile(rf"^{_TIMESTAMP_WHITESPACE}+|{_TIMESTAMP_WHITESPACE}+$")
_OFFSET_SUFFIX = re.compile(rf"{_TIMESTAMP_WHITESPACE}*({_WHOLE_NUMERIC_OFFSET})(?:[.,](\d+))?")
_UTC_SUFFIX = re.compile(rf"{_TIMESTAMP_WHITESPACE}*[Zz]")
_ZONED_SLASH_CLOCK_PREFIX = re.compile(
    r"(\d{4}/\d{1,2}/\d{1,2}|\d{1,2}/\d{1,2}/\d{4})"
    rf"(?:{_TIMESTAMP_WHITESPACE}*[/Tt]{_TIMESTAMP_WHITESPACE}*|{_TIMESTAMP_WHITESPACE}+)"
    rf"(?={_CLOCK}(?:[.,]\d+)?{_TIMESTAMP_WHITESPACE}*(?:[Zz]|{_NUMERIC_OFFSET})$)"
)
# Slash-clock offsets that may precede UT/UTC/GMT, including a one-digit minute (`+00:5`).
_SLASH_ZONE_WORD_OFFSET = rf"[+-](?:{_CLOCK}|\d{{2}}:\d)(?:[.,]\d+)?"
_SLASH_ZONE_WORD = re.compile(
    rf"(?P<head>(?:\d{{4}}/\d{{1,2}}/\d{{1,2}}|\d{{1,2}}/\d{{1,2}}/\d{{4}})"
    rf"(?:{_TIMESTAMP_WHITESPACE}*[Tt/]{_TIMESTAMP_WHITESPACE}*|{_TIMESTAMP_WHITESPACE}+)"
    rf"{_CLOCK}(?:[.,]\d+)?)"
    rf"(?:{_TIMESTAMP_WHITESPACE}*(?P<off>{_SLASH_ZONE_WORD_OFFSET}))?"
    rf"{_TIMESTAMP_WHITESPACE}*(?P<zone>GMT|UTC|UT)\Z",
    re.IGNORECASE,
)
_OFFSET_FIELDS = re.compile(
    r"([+-])(\d{2})(?::?(\d{1,2})(?::?(\d{2}))?)?(?:[.,]\d+)?\Z"
)
_EXPANDED_YEAR = re.compile(r"[+-][0-9]{6}(?=-|[0-9]|W)")
_TIMESTAMP_CLOCK = re.compile(
    r"(\d{4}(?:-\d{2}-\d{2}|\d{4}|-W\d{2}(?:-[1-7])?|W\d{2}[1-7]?))"
    # Only ASCII digits are ambiguous after an extended week weekday.
    rf"({_TIMESTAMP_WHITESPACE}+|[^0-9]|(?<!-W\d{{2}}-[1-7])[0-9])({_CLOCK})"
    rf"(?:[.,](\d+)|(?=$|{_TIMESTAMP_WHITESPACE}*(?:[Zz]|{_NUMERIC_OFFSET})$))"
)


class DatabaseBusy(Exception):
    """Another connection held the write lock past the busy timeout."""


class DatabaseFailure(Exception):
    """SQLite failed for a reason other than lock contention."""


class ParentScanNotFound(Exception):
    """parent_id does not match a stored scan."""


class ClauseParentRejected(Exception):
    """parent_id refers to a clause scan, which cannot own further clauses."""


def _translate(exc: sqlite3.OperationalError) -> Exception:
    message = str(exc).lower()
    if "locked" in message or "busy" in message:
        return DatabaseBusy("Database is locked")
    return DatabaseFailure("Database error")


def _subtract_offset_fraction(clock: str, offset: str, sign: str) -> tuple[int, str]:
    context = Context(prec=max(len(clock), len(offset)) + 1)
    adjusted = context.subtract(Decimal(f"0.{clock}"), Decimal(f"{sign}0.{offset}"))
    carry = int(adjusted.to_integral_value(rounding=ROUND_FLOOR))
    remainder = format(context.subtract(adjusted, carry), "f").partition(".")[2]
    return carry, remainder.rstrip("0")


def _offset_within_day(offset: str) -> bool:
    """True when the offset's whole seconds are strictly inside one day.

    A trailing zone word drops an in-range offset. ``+24:00`` and ``+23:59:60``
    are not in range, and those timestamps stay unparsed.
    """
    fields = _OFFSET_FIELDS.fullmatch(offset)
    if fields is None:
        return False
    hours = int(fields.group(2))
    minutes = int(fields.group(3) or 0)
    seconds = int(fields.group(4) or 0)
    return hours * 3600 + minutes * 60 + seconds < 86_400


def _fold_slash_zone_word(text: str) -> str:
    """Fold a trailing UT/UTC/GMT on a slash clock into Z.

    A bare zone word is the same UTC suffix as Z. When a numeric offset
    precedes the word and is in range, the word drops that offset and the
    clock stays on UTC. Out-of-range offsets are left unchanged.
    """
    match = _SLASH_ZONE_WORD.fullmatch(text)
    if match is None:
        return text
    offset = match.group("off")
    if offset is not None and not _offset_within_day(offset):
        return text
    return f"{match.group('head')}Z"


def _offset_specifies_seconds(offset: str) -> bool:
    """True when the offset spells hour, minute, and second fields.

    ``+00:00:00.9`` and ``+000000.9`` name a zero second. ``+00.9`` and
    ``+00:00.9`` do not, and those fractions stay unused.
    """
    body = offset[1:]
    if body.count(":") >= 2:
        return True
    return ":" not in body and body.isdigit() and len(body) == 6


def _normalize_history_timestamp(value: str) -> tuple[datetime, int, str] | None:
    """Resolve the UTC clock, calendar year and fractional digits of a stored timestamp."""
    text = _TIMESTAMP_EDGE_WHITESPACE.sub("", value)
    text = _fold_slash_zone_word(text)
    if slash_day := _ZONED_SLASH_CLOCK_PREFIX.match(text):
        first, second, third = slash_day[1].split("/")
        year, month, day = (first, second, third) if len(first) == 4 else (third, first, second)
        text = f"{year}-{month.zfill(2)}-{day.zfill(2)}T{text[slash_day.end():]}"

    # Shifting by a Gregorian cycle preserves the calendar while giving datetime
    # room to parse expanded spellings of the supported calendar years, resolve
    # overflowing week dates in 9999, and apply offsets across their boundaries.
    year_shift = 0
    if expanded_year := _EXPANDED_YEAR.match(text):
        year = int(expanded_year[0])
        if not -1 <= year <= 10000 or expanded_year[0] == "-000000":
            return None
        parse_year = 400 + year % 400
        year_shift = year - parse_year
        text = f"{parse_year:04d}{text[expanded_year.end():]}"
    elif text.startswith("0000"):
        text = f"0400{text[4:]}"
        year_shift = -400
    elif text.startswith("9999"):
        text = f"9599{text[4:]}"
        year_shift = 400

    fraction = ""
    offset_fraction = None
    offset_sign = ""
    whole_offset = ""
    end_of_day = False
    if match := _TIMESTAMP_CLOCK.match(text):
        day, separator, clock, digits = match.groups()
        fraction = (digits or "").rstrip("0")
        if clock.startswith("24"):
            if clock[2:].replace(":", "").strip("0") or fraction:
                return None
            clock = "00"
            end_of_day = True
        suffix = text[match.end() :]
        numeric_offset = _OFFSET_SUFFIX.fullmatch(suffix)
        utc_suffix = _UTC_SUFFIX.fullmatch(suffix)
        if numeric_offset:
            suffix, offset_fraction = numeric_offset.groups()
            whole_offset = suffix
            offset_sign = suffix[0]
        elif utc_suffix:
            suffix = "Z"
        if digits is not None or end_of_day or numeric_offset or utc_suffix or len(separator) > 1:
            text = f"{day}T{clock}{suffix}"
    if text.endswith("z"):
        text = text[:-1] + "Z"
    try:
        timestamp = datetime.fromisoformat(text)
    except (ValueError, OverflowError):
        return None

    if timestamp.year in (1, 9999):
        shift = 400 if timestamp.year == 1 else -400
        timestamp = timestamp.replace(year=timestamp.year + shift)
        year_shift -= shift
    # datetime.fromisoformat drops a fractional offset whose whole seconds are
    # zero, and timedelta(0) is falsy. Keep those digits when the offset
    # actually spells a seconds field, including +00:00:00.9.
    offset = timestamp.utcoffset()
    if offset:
        timestamp = timestamp.replace(tzinfo=None) - offset
    elif timestamp.tzinfo is not None:
        timestamp = timestamp.replace(tzinfo=None)
    if offset_fraction and (offset or _offset_specifies_seconds(whole_offset)):
        carry, fraction = _subtract_offset_fraction(fraction, offset_fraction, offset_sign)
        timestamp += timedelta(seconds=carry)
    if end_of_day:
        timestamp += timedelta(days=1)
    return timestamp, timestamp.year + year_shift, fraction


def _history_timestamp(value: str) -> str:
    """Sort stored timestamps by UTC instant, retaining all fractional digits."""
    normalized = _normalize_history_timestamp(value)
    if normalized is None:
        return value
    timestamp, year, fraction = normalized
    day = timestamp.date().isoformat()
    # ':' sorts after '9' in SQLite, putting five-digit years after four-digit years.
    sort_year = f":{year}" if year >= 10000 else f"{year:04d}"
    return f"{sort_year}{day[4:]}T{timestamp.time().isoformat(timespec='seconds')}.{fraction}"


def _activity_day(value: str) -> str:
    normalized = _normalize_history_timestamp(value)
    if normalized is None:
        return value[:10]
    timestamp, year, _ = normalized
    return f"{year:04d}{timestamp.date().isoformat()[4:]}"


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        try:
            connection = sqlite3.connect(self.path, timeout=BUSY_TIMEOUT_SECONDS)
        except sqlite3.OperationalError as exc:
            raise _translate(exc) from exc
        except sqlite3.Error as exc:
            raise DatabaseFailure("Database error") from exc
        try:
            connection.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
            try:
                yield connection
            except sqlite3.IntegrityError:
                raise
            except sqlite3.OperationalError as exc:
                raise _translate(exc) from exc
            except sqlite3.Error as exc:
                raise DatabaseFailure("Database error") from exc
        finally:
            connection.close()

    def initialize(self) -> None:
        with self._connection() as connection:
            # journal_mode cannot change inside a transaction.
            connection.execute("PRAGMA journal_mode = WAL")
            with connection:
                for table in ("scans", "traces"):
                    connection.execute(
                        f"""
                        CREATE TABLE IF NOT EXISTS {table} (
                            id INTEGER PRIMARY KEY,
                            payload TEXT NOT NULL,
                            score REAL NOT NULL,
                            flagged INTEGER NOT NULL,
                            categories TEXT NOT NULL,
                            created_at TEXT NOT NULL
                        )
                        """
                    )
                self._ensure_scan_columns(connection)

    def _ensure_scan_columns(self, connection: sqlite3.Connection) -> None:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(scans)")}
        if "kind" not in columns:
            connection.execute(
                "ALTER TABLE scans ADD COLUMN kind TEXT NOT NULL DEFAULT 'case'"
            )
        if "parent_id" not in columns:
            connection.execute("ALTER TABLE scans ADD COLUMN parent_id INTEGER")
        if "body_text" not in columns:
            connection.execute("ALTER TABLE scans ADD COLUMN body_text TEXT")
        self._backfill_body_text(connection)
        connection.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS scans_clause_text
            ON scans(parent_id, body_text)
            WHERE kind = 'clause'
            """
        )

    def _backfill_body_text(self, connection: sqlite3.Connection) -> None:
        rows = connection.execute(
            "SELECT id, payload FROM scans WHERE body_text IS NULL"
        )
        for row_id, payload in rows:
            try:
                text = json.loads(payload)["request"]["text"]
            except (KeyError, TypeError, json.JSONDecodeError):
                continue
            if isinstance(text, str):
                connection.execute(
                    "UPDATE scans SET body_text = ? WHERE id = ?", (text, row_id)
                )

    def insert(
        self,
        table: Table,
        submitted: dict[str, Any],
        result: dict[str, Any],
        parent_id: int | None = None,
    ) -> dict[str, Any]:
        if table == "scans":
            return self._insert_scan(submitted, result, parent_id)
        if parent_id is not None:
            raise ValueError("parent_id is only valid for scans")
        created_at = datetime.now(UTC).isoformat(timespec="microseconds")
        payload = json.dumps({"request": submitted, "result": result}, allow_nan=False)
        with self._connection() as connection, connection:
            cursor = connection.execute(
                f"""
                INSERT INTO {table} (payload, score, flagged, categories, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    payload,
                    result["score"],
                    result["flagged"],
                    json.dumps(result["categories"]),
                    created_at,
                ),
            )
            return {"id": cursor.lastrowid, "created_at": created_at, **result}

    def _insert_scan(
        self,
        submitted: dict[str, Any],
        result: dict[str, Any],
        parent_id: int | None,
    ) -> dict[str, Any]:
        text = submitted.get("text")
        if not isinstance(text, str):
            text = ""
        kind = CLAUSE_KIND if parent_id is not None else CASE_KIND
        with self._connection() as connection:
            if parent_id is not None:
                self._require_case_parent(connection, parent_id)
                existing = self._find_clause(connection, parent_id, text)
                if existing is not None:
                    return existing
            created_at = datetime.now(UTC).isoformat(timespec="microseconds")
            payload = json.dumps({"request": submitted, "result": result})
            try:
                with connection:
                    cursor = connection.execute(
                        """
                        INSERT INTO scans (
                            payload, score, flagged, categories, created_at,
                            kind, parent_id, body_text
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            payload,
                            result["score"],
                            result["flagged"],
                            json.dumps(result["categories"]),
                            created_at,
                            kind,
                            parent_id,
                            text,
                        ),
                    )
                    row_id = cursor.lastrowid
            except sqlite3.IntegrityError:
                if parent_id is None:
                    raise
                raced = self._find_clause(connection, parent_id, text)
                if raced is None:
                    raise
                return raced
            stored = self._read_scan(connection, row_id)
            if stored is None:
                raise DatabaseFailure("Database error")
            return stored

    def _require_case_parent(self, connection: sqlite3.Connection, parent_id: int) -> None:
        if isinstance(parent_id, bool) or not MIN_SQLITE_INTEGER <= parent_id <= MAX_SQLITE_INTEGER:
            raise ParentScanNotFound
        row = connection.execute(
            "SELECT kind FROM scans WHERE id = ?", (parent_id,)
        ).fetchone()
        if row is None:
            raise ParentScanNotFound
        if row[0] != CASE_KIND:
            raise ClauseParentRejected

    def _find_clause(
        self, connection: sqlite3.Connection, parent_id: int, text: str
    ) -> dict[str, Any] | None:
        row = connection.execute(
            """
            SELECT id, created_at, payload, kind, parent_id, body_text
            FROM scans
            WHERE kind = ? AND parent_id = ? AND body_text = ?
            """,
            (CLAUSE_KIND, parent_id, text),
        ).fetchone()
        return self._scan_result(row) if row is not None else None

    def _read_scan(self, connection: sqlite3.Connection, row_id: int | None) -> dict[str, Any] | None:
        if row_id is None:
            return None
        row = connection.execute(
            """
            SELECT id, created_at, payload, kind, parent_id, body_text
            FROM scans WHERE id = ?
            """,
            (row_id,),
        ).fetchone()
        return self._scan_result(row) if row is not None else None

    def list(self, table: Table, limit: int) -> list[dict[str, Any]]:
        with self._connection() as connection:
            connection.create_function(
                "history_timestamp", 1, _history_timestamp, deterministic=True
            )
            if table == "scans":
                # Clause rows are evidence inside a dissection, not cases.
                rows = connection.execute(
                    """
                    SELECT id, created_at, payload, kind, parent_id, body_text
                    FROM scans
                    WHERE kind = ?
                    ORDER BY history_timestamp(created_at) DESC, id DESC LIMIT ?
                    """,
                    (CASE_KIND, limit),
                )
                return [self._scan_result(row) for row in rows]
            rows = connection.execute(
                """
                SELECT id, created_at, payload FROM traces
                ORDER BY history_timestamp(created_at) DESC, id DESC LIMIT ?
                """,
                (limit,),
            )
            return [self._trace_result(row) for row in rows]

    def get(self, table: Table, row_id: int) -> dict[str, Any] | None:
        if isinstance(row_id, bool) or not MIN_SQLITE_INTEGER <= row_id <= MAX_SQLITE_INTEGER:
            return None
        with self._connection() as connection:
            if table == "scans":
                return self._read_scan(connection, row_id)
            row = connection.execute(
                "SELECT id, created_at, payload FROM traces WHERE id = ?",
                (row_id,),
            ).fetchone()
            return self._trace_result(row) if row is not None else None

    def activity(self) -> Iterator[tuple[Table, float, bool, list[str], str]]:
        with self._connection() as connection:
            rows = connection.execute(
                """
                SELECT 'scans', score, flagged, categories, created_at
                FROM scans
                WHERE kind = ?
                UNION ALL
                SELECT 'traces', score, flagged, categories, created_at
                FROM traces
                """,
                (CASE_KIND,),
            )
            for kind, score, flagged, categories, created_at in rows:
                yield kind, score, bool(flagged), json.loads(categories), _activity_day(created_at)

    @staticmethod
    def _scan_result(row: tuple[Any, ...]) -> dict[str, Any]:
        row_id, created_at, payload, kind, parent_id, body_text = row
        stored = json.loads(payload)
        request = stored.get("request")
        if isinstance(body_text, str):
            text = body_text
        elif isinstance(request, dict) and isinstance(request.get("text"), str):
            text = request["text"]
        else:
            text = ""
        if kind not in (CASE_KIND, CLAUSE_KIND):
            kind = CASE_KIND
        return {
            "id": row_id,
            "created_at": created_at,
            **stored["result"],
            "text": text,
            "kind": kind,
            "parent_id": parent_id,
        }

    @staticmethod
    def _trace_result(row: tuple[int, str, str]) -> dict[str, Any]:
        row_id, created_at, payload = row
        result = json.loads(payload)["result"]
        if isinstance(label := result.get("trace_id"), str):
            # Rows saved before label validation can contain unpaired surrogates.
            result["trace_id"] = re.sub(r"[\ud800-\udfff]", "\ufffd", label)
        return {"id": row_id, "created_at": created_at, **result}
