import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database, _activity_day, _history_timestamp
from app.insights import Day, overview


@pytest.mark.parametrize(("first", "second", "key"), [
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28/001500.000001 UTC",
        "2026-11-28T00:15:00.000001", id="bare-utc",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28/001500.000001UTC",
        "2026-11-28T00:15:00.000001", id="glued-utc",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28/001500.000001 utc",
        "2026-11-28T00:15:00.000001", id="lower-utc",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28/001500.000001 GMT",
        "2026-11-28T00:15:00.000001", id="bare-gmt",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28/001500.000001 UT",
        "2026-11-28T00:15:00.000001", id="bare-ut",
    ),
    pytest.param(
        "2026/11/28/001500Z", "2026/11/28/001500 UTC",
        "2026-11-28T00:15:00.", id="no-fraction",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "2026/11/28 001500.000001 UTC",
        "2026-11-28T00:15:00.000001", id="space-separator",
    ),
    pytest.param(
        "2026/11/28/001500.000001Z", "11/28/2026/001500.000001 UTC",
        "2026-11-28T00:15:00.000001", id="month-first",
    ),
    pytest.param(
        "2026/11/28/001500.000001+00:00", "2026/11/28/001500.000001+00:00 UTC",
        "2026-11-28T00:15:00.000001", id="zero-offset-utc",
    ),
    pytest.param(
        "2026/11/28/001500.000001+00:00", "2026/11/28/001500.000001+00:01:00 GMT",
        "2026-11-28T00:15:00.000001", id="minute-offset-gmt",
    ),
    pytest.param(
        "2026/11/28/001500.000001+00:00", "11/28/2026/001500.000001+00:00 UTC",
        "2026-11-28T00:15:00.000001", id="month-first-zero-offset",
    ),
    pytest.param(
        "2026/11/28/001500.000001+00:00", "2026/11/28/001500.000001+00:01:00.25 GMT",
        "2026-11-28T00:15:00.000001", id="fractional-offset-gmt",
    ),
    pytest.param(
        "2026/11/28/001500.000001+00:00", "2026/11/28/001500.000001+00:01:00,25 GMT",
        "2026-11-28T00:15:00.000001", id="comma-offset-gmt",
    ),
])
def test_slash_zone_word_shares_history_order_and_activity_date(
    tmp_path: Path, first: str, second: str, key: str,
) -> None:
    db = Database(tmp_path / "history.sqlite3")
    db.initialize()
    result = {"score": 0.0, "flagged": False, "categories": [], "signals": []}

    for table in ("scans", "traces"):
        submitted = {"text": "Public report"} if table == "scans" else {"trace_id": "report"}
        for stamp in (first, second):
            row = db.insert(table, submitted, result)
            with closing(sqlite3.connect(db.path)) as connection, connection:
                connection.execute(
                    f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row["id"]),
                )
        for limit in (2, 1):
            items = db.list(table, limit)
            assert [(item["id"], item["created_at"]) for item in items] == [(2, second), (1, first)][:limit]

    assert [_history_timestamp(stamp) for stamp in (first, second)] == [key, key]
    assert overview(db).trend == [Day(date="2026-11-28", scans=2, traces=2)]


def test_zone_word_slash_clock_does_not_outrank_a_later_instant(tmp_path: Path) -> None:
    later = "2026-11-28T23:59:00Z"
    earlier = "2026/11/28/001500.000001+00:00 UTC"
    db = Database(tmp_path / "history.sqlite3")
    db.initialize()
    result = {"score": 0.0, "flagged": False, "categories": [], "signals": []}

    for table in ("scans", "traces"):
        submitted = {"text": "Public report"} if table == "scans" else {"trace_id": "report"}
        for stamp in (later, earlier):
            row = db.insert(table, submitted, result)
            with closing(sqlite3.connect(db.path)) as connection, connection:
                connection.execute(
                    f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row["id"]),
                )
        for limit in (2, 1):
            items = db.list(table, limit)
            assert [(item["id"], item["created_at"]) for item in items] == [(1, later), (2, earlier)][:limit]

    assert _history_timestamp(later) == "2026-11-28T23:59:00."
    assert _history_timestamp(earlier) == "2026-11-28T00:15:00.000001"
    assert overview(db).trend == [Day(date="2026-11-28", scans=2, traces=2)]


@pytest.mark.parametrize("stamp", [
    "2026/11/28/001500.000001+24:00 UTC",
    "2026/11/28/001500.000001+23:59:60 GMT",
    "2026/11/28/001500.000001-24:00 UT",
])
def test_out_of_range_slash_offset_with_zone_word_stays_raw(stamp: str) -> None:
    assert _history_timestamp(stamp) == stamp
    assert _activity_day(stamp) == stamp[:10]
