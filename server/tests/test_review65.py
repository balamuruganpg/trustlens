import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database, _history_timestamp
from app.insights import Day, overview


@pytest.mark.parametrize(("first", "second", "key", "day"), [
    pytest.param(
        "2026/11/28/001500 Z", "2026/11/28/001500Z",
        "2026-11-28T00:15:00.", "2026-11-28", id="year-first-slash-space-before-z",
    ),
    pytest.param(
        "11/28/2026/001500Z", "11/28/2026/001500 Z",
        "2026-11-28T00:15:00.", "2026-11-28", id="month-first-slash-space-before-z",
    ),
    pytest.param(
        "2026-11-28T00:15:00Z", "2026-11-28 \t00:15:00 Z",
        "2026-11-28T00:15:00.", "2026-11-28", id="mixed-separator-space-before-z",
    ),
    pytest.param(
        "+010000-01-02T00:00:00.000001Z", "+0100000102T000000.000001Z",
        ":10000-01-02T00:00:00.000001", "10000-01-02", id="compact-expanded-year",
    ),
    pytest.param(
        "00001231T231000Z", "+000000-12-31T23:10:00Z",
        "0000-12-31T23:10:00.", "0000-12-31", id="expanded-year-zero",
    ),
    pytest.param(
        "0000-01-01T00:00:00.0000001+00:00:00.0000002", "-000001-12-31T23:59:59.9999999Z",
        "-001-12-31T23:59:59.9999999", "-001-12-31", id="expanded-year-minus-one",
    ),
])
def test_equivalent_timestamps_share_history_order_and_activity_date(
    tmp_path: Path, first: str, second: str, key: str, day: str,
) -> None:
    db = Database(tmp_path / "history.sqlite3")
    db.initialize()
    result = {"score": 0.0, "flagged": False, "categories": [], "signals": []}

    for table in ("scans", "traces"):
        submitted = {"text": "Public report"} if table == "scans" else {"trace_id": "report"}
        for stamp in (first, second):
            row = db.insert(table, submitted, result)
            with closing(sqlite3.connect(db.path)) as connection, connection:
                connection.execute(f"UPDATE {table} SET created_at = ? WHERE id = ?", (stamp, row["id"]))

        for limit in (2, 1):
            items = db.list(table, limit)
            assert [(item["id"], item["created_at"]) for item in items] == [(2, second), (1, first)][:limit]

    assert [_history_timestamp(stamp) for stamp in (first, second)] == [key, key]
    assert overview(db).trend == [Day(date=day, scans=2, traces=2)]
