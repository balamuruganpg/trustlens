import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database, _history_timestamp
from app.insights import Day, overview


@pytest.mark.parametrize(("first", "second"), [
    pytest.param(
        "2026/11/27\u202f\ufeff231500-01:00", "2026-11-28T00:15:00Z",
        id="slash-date-mixed-whitespace",
    ),
    pytest.param(
        "2026-11-28T00:15:00Z", "2026-11-27\u202f\ufeff231500-01:00",
        id="dashed-date-mixed-whitespace",
    ),
])
def test_mixed_date_clock_whitespace_preserves_history_and_activity(
    tmp_path: Path, first: str, second: str,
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

    assert [_history_timestamp(stamp) for stamp in (first, second)] == ["2026-11-28T00:15:00."] * 2
    assert overview(db).trend == [Day(date="2026-11-28", scans=2, traces=2)]
