import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database, _history_timestamp
from app.engines import _file_operands
from app.insights import Day, overview


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "file_write", "file_delete", "upload"])
@pytest.mark.parametrize(("directory", "filename"), [
    ("/stage", {"name": "report.txt", "basename": "report.txt"}),
    ("/stage", {"name": "report.txt", "basename": ["report.txt"]}),
    ("/stage", {"name": ["report.txt"], "basename": "report.txt"}),
    ({"path": "/stage", "folder": ["/stage"]}, "report.txt"),
    ({"path": ["/stage"], "folder": "/stage"}, "report.txt"),
])
def test_structured_file_hint_aliases_pair_scalar_and_singleton_list(
    tool: str, directory: object, filename: object,
) -> None:
    args = {"paths": [{"path": ""}], "directory": directory, "filename": filename}
    assert list(_file_operands(args, tool, "/stage", include_attachments=tool == "upload")) == [
        ("report.txt", "/stage"),
    ]


@pytest.mark.parametrize(("first", "second", "key", "day"), [
    ("2026/11/28/001500Z", "2026/11/28/001500+00:00", "2026-11-28T00:15:00.", "2026-11-28"),
    ("11/28/2026/001500.000001z", "2026-11-28T00:15:00.000001Z", "2026-11-28T00:15:00.000001", "2026-11-28"),
    ("2026-11-28T00:15:00Z", "2026-11-28 \t00:15:00Z", "2026-11-28T00:15:00.", "2026-11-28"),
    ("2026-11-28T00:15:00Z", "20261128\r\n001500", "2026-11-28T00:15:00.", "2026-11-28"),
    ("00001231T231000Z", "0000-12-31T23:10:00Z", "0000-12-31T23:10:00.", "0000-12-31"),
    ("00010101T001000+01:00", "00001231T231000Z", "0000-12-31T23:10:00.", "0000-12-31"),
    ("+010000-01-02T00:00:00.000001Z", "9999-W52-7T00:00:00.000001Z", ":10000-01-02T00:00:00.000001", "10000-01-02"),
    ("+010000-01-02T00:00:00.000001Z", "9999W527T000000.000001Z", ":10000-01-02T00:00:00.000001", "10000-01-02"),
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
