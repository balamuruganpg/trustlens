import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.db import Database
from app.engines import _file_operands
from app.insights import Day, overview


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "file_write", "file_delete", "upload"])
@pytest.mark.parametrize("hints", [
    {"directory": {"path": "/stage", "directory": "/stage"}},
    {"folder": "/stage"},
    {"filename": {"name": "report.txt", "basename": "report.txt"}},
    {"basename": "report.txt"},
    {"folder": "/stage", "basename": "report.txt"},
    {"folder": ["/stage"], "basename": ["report.txt"]},
])
def test_equivalent_file_hint_aliases_emit_one_operand(tool: str, hints: dict) -> None:
    args = {"paths": [{"path": ""}], "directory": "/stage", "filename": "report.txt", **hints}
    assert list(_file_operands(args, tool, "/base", include_attachments=tool == "upload")) == [
        ("report.txt", "/stage"),
    ]


def test_distinct_hint_values_and_records_keep_their_operands() -> None:
    args = {"files": [
        {"directory": "/stage", "folder": "/draft", "filename": "report.txt", "basename": "notes.txt"},
        {"directory": "/stage", "folder": "/stage", "filename": "report.txt", "basename": "report.txt"},
    ]}
    assert sorted(_file_operands(args, "file_read", "/base")) == [
        ("notes.txt", "/draft"), ("notes.txt", "/stage"),
        ("report.txt", "/draft"), ("report.txt", "/stage"), ("report.txt", "/stage"),
    ]


@pytest.mark.parametrize(("stamp", "day"), [
    ("2026-11-28T00:15:00Z", "2026-11-28"),
    ("2026-11-27T23:15:00-01:00", "2026-11-28"),
    ("2026/11/28/060000+05:45", "2026-11-28"),
    ("20261128T001500", "2026-11-28"),
    ("2026-W48-6T00:15:00", "2026-11-28"),
    ("2026-11-28T00:00:00.1+00:00:00.2", "2026-11-27"),
])
def test_daily_activity_uses_utc_date(tmp_path: Path, stamp: str, day: str) -> None:
    db = Database(tmp_path / "activity.sqlite3")
    db.initialize()
    result = {"score": 0.0, "flagged": False, "categories": [], "signals": []}
    scan = db.insert("scans", {"text": "Public report"}, result)
    clause = db.insert("scans", {"text": "Public"}, result, parent_id=scan["id"])
    trace = db.insert("traces", {"trace_id": "report"}, {**result, "flagged": True})
    with closing(sqlite3.connect(db.path)) as connection, connection:
        connection.execute("UPDATE scans SET created_at = ? WHERE id = ?", (stamp, scan["id"]))
        connection.execute("UPDATE scans SET created_at = ? WHERE id = ?", (stamp, clause["id"]))
        connection.execute("UPDATE traces SET created_at = ? WHERE id = ?", (stamp, trace["id"]))

    assert overview(db).trend == [Day(date=day, scans=1, traces=1, flagged=1)]
