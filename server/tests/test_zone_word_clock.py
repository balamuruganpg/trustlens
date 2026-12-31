"""ISO `T` clocks followed by a bare zone word share Case Files' UTC instant.

Grok round 2 #2: `2026-11-28T22:00:00 PST` is 06:00 UTC on 2026-11-29 in
Case Files, but the server kept the raw text as the sort key, so `limit`
dropped it behind `2026-11-29T03:00:00Z` and the trend counted it on
2026-11-28. Every expected key below is the instant `parseStoredTimestamp`
returns for the same text (captured from web/src/lib/caseOrder.ts).
"""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database, _activity_day, _history_timestamp, _normalize_history_timestamp
from app.insights import overview

RESULT = {"score": 0.0, "flagged": False, "categories": [], "signals": []}

PARSED = [
    ("2026-11-28T22:00:00 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00:00 EST", "2026-11-29T03:00:00."),
    ("2026-11-28T22:00:00 CST", "2026-11-29T04:00:00."),
    ("2026-11-28T22:00:00 CDT", "2026-11-29T03:00:00."),
    ("2026-11-28T22:00:00 MST", "2026-11-29T05:00:00."),
    ("2026-11-28T22:00:00 MDT", "2026-11-29T04:00:00."),
    ("2026-11-28T22:00:00 EDT", "2026-11-29T02:00:00."),
    ("2026-11-28T22:00:00 PDT", "2026-11-29T05:00:00."),
    ("2026-11-28T22:00:00PST", "2026-11-29T06:00:00."),
    ("2026-11-28t22:00:00 pst", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T22 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00:00.5 PST", "2026-11-29T06:00:00.5"),
    ("2026-11-28T22:00:00,5 PST", "2026-11-29T06:00:00.5"),
    ("2026-11-28T22:00:00.123456789 PST", "2026-11-29T06:00:00.123456789"),
    ("2026-11-28T22:00:00.0 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T2200 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T220000 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00:00\tPST", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00:00 PST", "2026-11-29T06:00:00."),
    ("2026-11-28T22:00:00 GMT", "2026-11-28T22:00:00."),
    ("2026-11-28T22:00:00 UTC", "2026-11-28T22:00:00."),
    ("2026-11-28T22:00:00 UT", "2026-11-28T22:00:00."),
    ("2026-11-28T22:00:00GMT", "2026-11-28T22:00:00."),
    ("2026-11-28T22:00:00.25 utc", "2026-11-28T22:00:00.25"),
    ("2026-11-28T24:00:00 PST", "2026-11-29T08:00:00."),
    ("2026-11-28T24:00:00 GMT", "2026-11-29T00:00:00."),
    ("0000-01-01T00:00:00 EST", "0000-01-01T05:00:00."),
    ("9999-12-31T22:00:00 PST", ":10000-01-01T06:00:00."),
]

# Case Files returns null for these, so they keep the raw-text key.
UNPARSED = [
    "2026-02-30T22:00:00 PST",
    "2026-11-28T25:00:00 PST",
    "2026-11-28T22:60:00 PST",
    "2026-11-28T22:00:00 XST",
    "2026-11-28T22:00:00 PST PST",
    "2026-11-28T22:00:00 ESTX",
]


@pytest.mark.parametrize(("stamp", "key"), PARSED)
def test_zone_word_clock_matches_case_files(stamp: str, key: str) -> None:
    assert _history_timestamp(stamp) == key


@pytest.mark.parametrize("stamp", UNPARSED)
def test_rejected_zone_word_clock_keeps_raw_key(stamp: str) -> None:
    assert _normalize_history_timestamp(stamp) is None
    assert _history_timestamp(stamp) == stamp


def _stamped(tmp_path: Path, table: str, stamps: list[str]) -> Database:
    db = Database(tmp_path / "history.sqlite3")
    db.initialize()
    submitted = {"text": "Public report"} if table == "scans" else {"trace_id": "report"}
    for stamp in stamps:
        row = db.insert(table, submitted, RESULT)
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.execute(f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row["id"]))
    return db


@pytest.mark.parametrize(("zoned", "iso"), [
    pytest.param("2026-11-28T22:00:00 PST", "2026-11-29T03:00:00Z", id="pst-evening"),
    pytest.param("2026-11-28T22:00:00 EST", "2026-11-29T01:00:00Z", id="est-evening"),
])
@pytest.mark.parametrize("table", ["scans", "traces"])
def test_zone_word_clock_survives_limit_and_trend(tmp_path: Path, table: str, zoned: str, iso: str) -> None:
    db = _stamped(tmp_path, table, [zoned, iso])

    assert [item["id"] for item in db.list(table, 2)] == [1, 2]
    assert [item["id"] for item in db.list(table, 1)] == [1]
    assert _activity_day(zoned) == "2026-11-29"
    assert {day.date for day in overview(db).trend} == {"2026-11-29"}
