"""Legacy timestamps that Case Files parses through ``Date.parse`` share the history order.

Each pair below came from a Grok review repro: the server used the legacy
stamp as a raw-text sort key, so ``limit`` returned it ahead of, or instead
of, a later ISO row.
"""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app import db as db_module
from app import legacy_timestamps
from app.db import Database, _activity_day, _history_timestamp
from app.insights import overview

RESULT = {"score": 0.0, "flagged": False, "categories": [], "signals": []}


def _stamped(tmp_path: Path, table: str, stamps: list[str]) -> Database:
    db = Database(tmp_path / "history.sqlite3")
    db.initialize()
    submitted = {"text": "Public report"} if table == "scans" else {"trace_id": "report"}
    for stamp in stamps:
        row = db.insert(table, submitted, RESULT)
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.execute(f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row["id"]))
    return db


@pytest.mark.parametrize(("legacy", "iso", "key", "legacy_is_newer"), [
    pytest.param("Nov 28 2026 00:15:00Z", "2026-11-29T00:00:00Z", "2026-11-28T00:15:00.", False, id="month-name"),
    pytest.param("2026/11/28 12:00:00", "2026-11-29T11:00:00Z", "2026-11-28T12:00:00.", False, id="zoneless-slash"),
    pytest.param("(case) 2026-11-29T12:00:00Z", "2026-11-29T11:00:00Z", "2026-11-29T12:00:00.", True, id="leading-comment"),
    pytest.param("Sat, 28 Nov 2026 12:00:00 GMT", "2026-11-29T11:00:00Z", "2026-11-28T12:00:00.", False, id="rfc-2822"),
    pytest.param("Sat Nov 28 12:00:00 2026", "2026-11-29T11:00:00Z", "2026-11-28T12:00:00.", False, id="asctime"),
    pytest.param("2026.11.28 12:00:00Z", "2026-11-29T11:00:00Z", "2026-11-28T12:00:00.", False, id="dotted"),
    pytest.param("2026.11.28 12:00:00", "2026-11-29T11:00:00Z", "2026-11-28T12:00:00.", False, id="dotted-zoneless"),
    pytest.param("11-29-2026 12:00:00Z", "2026-11-28T12:00:00Z", "2026-11-29T12:00:00.", True, id="us-dashed"),
    pytest.param("12:00:00 2026-11-29", "2026-11-28T12:00:00Z", "2026-11-29T12:00:00.", True, id="time-first"),
    pytest.param("2026-11-29 11:00:00 PM", "2026-11-29T12:00:00Z", "2026-11-29T23:00:00.", True, id="pm"),
    pytest.param("2026-11-29 11:00 PM", "2026-11-29T12:00:00Z", "2026-11-29T23:00:00.", True, id="short-pm"),
    pytest.param("2026-11-29 11:00:00 pm", "2026-11-29T12:00:00Z", "2026-11-29T23:00:00.", True, id="lower-pm"),
    pytest.param("11/29/26 12:00:00Z", "2026-11-28T12:00:00Z", "2026-11-29T12:00:00.", True, id="two-digit-year"),
    pytest.param("11/29/26 12:00:00", "2026-11-28T12:00:00Z", "2026-11-29T12:00:00.", True, id="two-digit-year-zoneless"),
])
@pytest.mark.parametrize("table", ["scans", "traces"])
def test_legacy_clock_shares_history_order(
    tmp_path: Path, table: str, legacy: str, iso: str, key: str, legacy_is_newer: bool,
) -> None:
    db = _stamped(tmp_path, table, [legacy, iso])
    newest_first = [(1, legacy), (2, iso)] if legacy_is_newer else [(2, iso), (1, legacy)]

    for limit in (2, 1):
        items = db.list(table, limit)
        assert [(item["id"], item["created_at"]) for item in items] == newest_first[:limit]
    assert _history_timestamp(legacy) == key
    assert _activity_day(legacy) == key[:10]
    assert {day.date for day in overview(db).trend} == {key[:10], iso[:10]}


@pytest.mark.parametrize(("stamp", "key"), [
    # Values match Case Files' parseStoredTimestamp in a UTC browser.
    ("Nov 28 2026 12:00 EST", "2026-11-28T17:00:00."),
    ("Nov 28 2026 12:00 PDT", "2026-11-28T19:00:00."),
    ("Nov 28 2026 12:00 GMT+0100", "2026-11-28T11:00:00."),
    ("Nov 28 2026 12:00 GMT-8", "2026-11-28T20:00:00."),
    ("Nov 28 2026 12:00 -08:00", "2026-11-28T20:00:00."),
    ("Sat, 28 Nov 2026 12:00:00 +0530", "2026-11-28T06:30:00."),
    ("Nov 28 2026 12:00:00 +0100 (CET)", "2026-11-28T11:00:00."),
    ("Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)", "1970-01-01T00:00:00."),
    ("November 28, 2026 9:05:07", "2026-11-28T09:05:07."),
    ("28-Nov-2026 12:00", "2026-11-28T12:00:00."),
    ("Nov 28 2026 12:00:00 AM", "2026-11-28T00:00:00."),
    ("Nov 28 2026 12:30 PM", "2026-11-28T12:30:00."),
    ("Nov 28 2026 24:00:00", "2026-11-29T00:00:00."),
    ("Nov 28 2026 12:00:00.5", "2026-11-28T12:00:00.5"),
    ("Nov 28 2026 12:00:00.123456 GMT", "2026-11-28T12:00:00.123456"),
    ("12:00:00.123456 2026-11-28 GMT", "2026-11-28T12:00:00.123456"),
    ("Dec 31 1999 23:00 -0100", "2000-01-01T00:00:00."),
    ("11/28/49 12:00", "2049-11-28T12:00:00."),
    ("11/28/50 12:00", "1950-11-28T12:00:00."),
    ("Feb 29 2028 12:00", "2028-02-29T12:00:00."),
    # Legacy offsets may exceed a day, and a stray minute becomes a date field.
    ("Nov 28 2026 12:00 +24:00", "2026-11-27T12:00:00."),
    ("Nov 28 2026 12:00 +0199", "2026-11-28T09:21:00."),
    ("Nov 28 2026 12:00 +23:99", "2026-11-27T13:00:00."),
    ("Nov 28 2026 12:00 GMT+5:30", "2026-11-28T06:30:00."),
    ("Nov 28 2026 12:60", "2026-11-28T12:00:00."),
    ("((note)) 2026-11-29T12:00:00Z", "2026-11-29T12:00:00."),
    ("2026-11-29T12:00:00Z (saved)", "2026-11-29T12:00:00."),
])
def test_legacy_clock_key_matches_case_files(stamp: str, key: str) -> None:
    assert _history_timestamp(stamp) == key


@pytest.mark.parametrize("stamp", [
    # Not on the calendar: Date.parse rolls these into the next month.
    "Feb 29 2026 12:00 GMT",
    "02/30/2026 12:00:00",
    "2026/02/30 12:00:00Z",
    # Out of range or not a clock.
    "Nov 28 2026 13:00 PM",
    "Nov 28 2026 12:00 +12345",
    "13/28/2026 12:00",
    "12345",
    "Nov 28 2026 12:00:00,5",
    "2026-11-28 garbage",
    "Saturday 2026-11-28 12:00 later",
    "not a date",
    "(unclosed 2026-11-29T12:00:00Z",
])
def test_unparsable_legacy_text_keeps_the_raw_key(stamp: str) -> None:
    assert _history_timestamp(stamp) == stamp


def test_legacy_grammar_is_part_of_the_derivation_fingerprint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    original = db_module._derivation_fingerprint()
    copy = tmp_path / "legacy_timestamps.py"
    copy.write_bytes(Path(legacy_timestamps.__file__).read_bytes() + b"\n# changed rule\n")
    monkeypatch.setattr(legacy_timestamps, "__file__", str(copy))

    assert db_module._derivation_fingerprint() != original


def test_history_endpoints_return_the_newest_instant_first(
    client, database_path: Path, trace_cases: dict,
) -> None:
    # Grok review repros: RFC 2822 and AM/PM stamps outranked a later ISO row.
    stamps = ["Sat, 28 Nov 2026 12:00:00 GMT", "2026-11-29T11:00:00Z", "2026-11-29 11:00:00 PM"]
    for _ in stamps:
        assert client.post("/api/scan", json={"text": "Public report"}).status_code == 200
        trace = next(iter(trace_cases.values()))
        assert client.post("/api/traces", json={"trace": trace}).status_code == 200
    with closing(sqlite3.connect(database_path)) as connection, connection:
        for table in ("scans", "traces"):
            ids = [row[0] for row in connection.execute(f"SELECT id FROM {table} ORDER BY id")]
            for row_id, stamp in zip(ids, stamps, strict=True):
                connection.execute(f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row_id))

    for path in ("/api/scans", "/api/traces"):
        assert [item["created_at"] for item in client.get(f"{path}?limit=1").json()["items"]] == [stamps[2]]
        assert [item["created_at"] for item in client.get(f"{path}?limit=3").json()["items"]] == stamps[::-1]
    trend = client.get("/api/insights/overview").json()["trend"]
    assert [(day["date"], day["scans"], day["traces"]) for day in trend] == [
        ("2026-11-28", 1, 1), ("2026-11-29", 2, 2),
    ]
