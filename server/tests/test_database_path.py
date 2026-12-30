"""A TRUSTLENS_DB path that loses its schema between connections fails at startup."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db import Database, DatabaseFailure


@pytest.mark.parametrize("path", [":memory:", "file::memory:?cache=shared"])
def test_non_persistent_database_path_is_rejected(path: str) -> None:
    with pytest.raises(DatabaseFailure, match="does not keep data between connections"):
        Database(Path(path)).initialize()


def test_app_refuses_to_start_on_memory_database(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.main import app

    monkeypatch.setenv("TRUSTLENS_DB", ":memory:")
    with pytest.raises(DatabaseFailure), TestClient(app):
        pass


def test_file_database_path_initializes_twice(tmp_path: Path) -> None:
    database = Database(tmp_path / "history.sqlite3")
    database.initialize()
    database.initialize()
