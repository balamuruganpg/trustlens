"""Cached history keys: same order and overview as deriving every row, without the per-row cost.

Each stored row caches ``_history_timestamp(created_at)`` and ``_activity_day(created_at)``.
These tests hold the cache to the derivation it replaces. They cover rows written
by the API, by a raw SQLite writer, by a database that predates the cache, and
after a rule change, and they check that a fresh cache really skips the Python
derivation.
"""

import json
import random
import sqlite3
from collections import Counter
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import app.db as db_module
from app.db import Database, _activity_day, _history_columns, _history_timestamp
from app.insights import CategoryCount, Day, Overview, Summary, _chronological, overview

RESULT = {"score": 0.25, "flagged": False, "categories": [], "signals": []}


def _stamp_corpus() -> list[str]:
    """Spellings the history order recognizes, plus raw text it leaves unparsed."""
    stamps = [
        "2026-11-28T09:19:01Z",
        "2026-11-28T09:19:01.000001Z",
        "2026-11-28T09:19:01.5+00:00",
        "2026-11-28 09:19:01.25Z",
        "2026-11-28t09:19:01.125z",
        "2026-11-28T15:04:05+05:45",
        "2026-11-28T15:04:05 +05:45",
        "2026-11-28T15:04:05 -0300",
        "2026-11-28T15:04:05+05:45:00.1234567",
        "2026-11-28T15:04:05.1+00:00:00.9",
        "2026-11-28T15:04:05.1-00:00:00.9",
        "2026-11-28T15:04:05+00:00:00.000000001",
        "2026-11-28T24:00:00 +05:45",
        "2026-11-28T24:00:00+00:00:00.1",
        "2026-11-28T12:00:00+00.1",
        "2026-11-28T12:00:00-0000,000001",
        "2026-11-28T12",
        "2026-11-28T1200",
        "20261128T091901Z",
        "2026-W48-6T09:19:01Z",
        "2026/11/28/1504+05:45",
        "11/28/2026/1504+05:45",
        "2026/11/28/150405+05:45.1234567",
        "11/28/2026/150405+05:45:00.1234567",
        "2026/11/28/240000+00:00:00.1",
        "2026/11/28/001500.000001Z",
        "2026/11/28/001500.000001 UTC",
        "2026/11/28 001500.000001 GMT",
        "2026/11/28/001500.000001+00:01:00.25 GMT",
        "2026/11/28/001500.000001+24:00 UTC",
        "+010000-01-01T00:10:01Z",
        "9999-12-31T23:10:00-01:00",
        "0000-12-31T23:10:00Z",
        "0001-01-01T00:10:00+01:00",
        "0001-01-01T00:00:00+00:00:00.000000001",
        "0000-01-01T00:00:00.0000001+00:00:00.0000002",
        "  2026-11-28T09:19:01Z\t",
        "﻿2026-11-28T09:19:01Z",
        "2035-04-03 12:00:01.500124Z",
        "2035-04-03T12:00:01.500123Z",
        "not a timestamp",
        "",
        "2026-13-40T99:99:99Z",
        "Nov 28 2026",
    ]
    # The insert path's own spelling, around the same instants.
    stamps += [f"2026-11-28T09:19:{second:02d}.{second * 37:06d}+00:00" for second in range(20)]
    return stamps


STAMPS = _stamp_corpus()


def _expected_order(stamps: dict[int, str]) -> list[int]:
    """Newest first by the derivation, equal instants by descending ID."""
    return [
        row_id
        for row_id, _ in sorted(
            stamps.items(), key=lambda item: (_history_timestamp(item[1]), item[0]), reverse=True
        )
    ]


def _submitted(table: str) -> dict[str, Any]:
    return {"text": "Public report"} if table == "scans" else {"trace_id": "report"}


def _set_created_at(db: Database, table: str, stamps: dict[int, str]) -> None:
    with closing(sqlite3.connect(db.path)) as connection, connection:
        connection.executemany(
            f"UPDATE {table} SET created_at = ? WHERE id = ?",
            [(stamp, row_id) for row_id, stamp in stamps.items()],
        )


def _cached(db: Database, table: str) -> dict[int, tuple[str | None, str | None]]:
    with closing(sqlite3.connect(db.path)) as connection:
        rows = connection.execute(f"SELECT id, history_key, activity_day FROM {table}")
        return {row_id: (key, day) for row_id, key, day in rows}


@pytest.fixture
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "history.sqlite3")
    database.initialize()
    return database


@pytest.fixture
def derivations(monkeypatch: pytest.MonkeyPatch) -> Iterator[Counter[str]]:
    """Count calls to the two Python derivations, wherever they run."""
    calls: Counter[str] = Counter()
    history_timestamp, activity_day = db_module._history_timestamp, db_module._activity_day

    def counted_history_timestamp(value: str) -> str:
        calls["history_timestamp"] += 1
        return history_timestamp(value)

    def counted_activity_day(value: str) -> str:
        calls["activity_day"] += 1
        return activity_day(value)

    monkeypatch.setattr(db_module, "_history_timestamp", counted_history_timestamp)
    monkeypatch.setattr(db_module, "_activity_day", counted_activity_day)
    yield calls


@pytest.mark.parametrize("table", ["scans", "traces"])
def test_inserted_rows_store_the_derivations_of_their_timestamp(db: Database, table: str) -> None:
    rows = [db.insert(table, _submitted(table), RESULT) for _ in range(3)]
    if table == "scans":
        rows.append(db.insert("scans", {"text": "One clause"}, RESULT, parent_id=rows[0]["id"]))

    cached = _cached(db, table)
    for row in rows:
        assert cached[row["id"]] == (
            _history_timestamp(row["created_at"]), _activity_day(row["created_at"]),
        )
        assert None not in cached[row["id"]]


@pytest.mark.parametrize("table", ["scans", "traces"])
def test_raw_writers_clear_the_cache_and_other_updates_keep_it(db: Database, table: str) -> None:
    first, second = (db.insert(table, _submitted(table), RESULT) for _ in range(2))

    with closing(sqlite3.connect(db.path)) as connection, connection:
        # A writer without TrustLens's functions: plain SQL only.
        connection.execute(f"UPDATE {table} SET created_at = ? WHERE id = ?", ("2001-01-01Z", first["id"]))
        connection.execute(f"UPDATE {table} SET score = 0.75 WHERE id = ?", (second["id"],))
        connection.execute(
            f"INSERT INTO {table} (id, payload, score, flagged, categories, created_at) "
            "SELECT 99, payload, score, flagged, categories, '2002-02-02Z' FROM "
            f"{table} WHERE id = ?",
            (second["id"],),
        )

    cached = _cached(db, table)
    assert cached[first["id"]] == (None, None)
    assert cached[99] == (None, None)
    assert cached[second["id"]] == _history_columns(second["created_at"])


def test_changing_a_scan_kind_clears_its_cache(db: Database) -> None:
    case = db.insert("scans", _submitted("scans"), RESULT)
    clause = db.insert("scans", {"text": "One clause"}, RESULT, parent_id=case["id"])

    with closing(sqlite3.connect(db.path)) as connection, connection:
        connection.execute("UPDATE scans SET kind = 'case', parent_id = NULL WHERE id = ?", (clause["id"],))

    assert _cached(db, "scans")[clause["id"]] == (None, None)
    assert [item["id"] for item in db.list("scans", 10)] == [clause["id"], case["id"]]


@pytest.mark.parametrize("table", ["scans", "traces"])
@pytest.mark.parametrize("seed", [13, 29])
def test_history_order_matches_the_derivation_with_and_without_the_cache(
    db: Database, table: str, seed: int,
) -> None:
    stamps = list(STAMPS)
    random.Random(seed).shuffle(stamps)
    ids = [db.insert(table, _submitted(table), RESULT)["id"] for _ in stamps]
    if table == "scans":
        # Clause rows are not cases and must not displace any case from a page.
        db.insert("scans", {"text": "One clause"}, RESULT, parent_id=ids[0])
    created_at = dict(zip(ids, stamps, strict=True))
    expected = _expected_order(created_at)

    _set_created_at(db, table, created_at)
    assert {_cached(db, table)[row_id] for row_id in ids} == {(None, None)}
    uncached = {limit: [item["id"] for item in db.list(table, limit)] for limit in (len(ids) + 5, 7, 1, 0)}

    db.initialize()  # Startup fills the keys that the raw writer cleared.
    cached = _cached(db, table)
    for row_id, stamp in created_at.items():
        assert cached[row_id] == (_history_timestamp(stamp), _activity_day(stamp))
    indexed = {limit: [item["id"] for item in db.list(table, limit)] for limit in uncached}

    for limit, order in uncached.items():
        assert order == expected[:limit]
        assert indexed[limit] == order


@pytest.mark.parametrize("table", ["scans", "traces"])
def test_a_fresh_cache_lists_without_running_the_derivation(
    db: Database, table: str, derivations: Counter[str],
) -> None:
    ids = [db.insert(table, _submitted(table), RESULT)["id"] for _ in range(30)]
    derivations.clear()

    assert [item["id"] for item in db.list(table, 10)] == ids[::-1][:10]
    assert derivations["history_timestamp"] == 0

    # One raw write: only that row is derived in the query, the rest still come from the cache.
    _set_created_at(db, table, {ids[0]: "2999-01-01T00:00:00Z"})
    assert [item["id"] for item in db.list(table, 3)] == [ids[0], *ids[::-1][:2]]
    assert derivations["history_timestamp"] == 1


@pytest.mark.parametrize("table", ["scans", "traces"])
def test_a_fresh_cache_walks_the_history_index_without_sorting(
    db: Database, table: str, monkeypatch: pytest.MonkeyPatch,
) -> None:
    for _ in range(5):
        db.insert(table, _submitted(table), RESULT)
    statements: list[str] = []
    connect = sqlite3.connect

    def traced_connect(*args: Any, **kwargs: Any) -> sqlite3.Connection:
        connection = connect(*args, **kwargs)
        connection.set_trace_callback(statements.append)
        return connection

    monkeypatch.setattr(sqlite3, "connect", traced_connect)
    db.list(table, 2)
    monkeypatch.undo()

    (page,) = [sql for sql in statements if "ORDER BY" in sql]
    assert "history_timestamp(" not in page
    with closing(sqlite3.connect(db.path)) as connection:
        plan = " | ".join(row[-1] for row in connection.execute(f"EXPLAIN QUERY PLAN {page}"))
    assert f"INDEX {table}_history" in plan, plan
    assert "TEMP B-TREE" not in plan, plan


def test_startup_adds_and_fills_the_cache_on_a_database_that_predates_it(tmp_path: Path) -> None:
    path = tmp_path / "legacy.sqlite3"
    payload = json.dumps({"request": {"text": "Public report"}, "result": {**RESULT, "trace_id": "t"}})
    created_at = {row_id: stamp for row_id, stamp in enumerate(STAMPS, start=1)}
    with closing(sqlite3.connect(path)) as connection, connection:
        # The schema before the cache: no history columns, indexes, or triggers.
        for table in ("scans", "traces"):
            connection.execute(
                f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, "
                "score REAL NOT NULL, flagged INTEGER NOT NULL, categories TEXT NOT NULL, "
                "created_at TEXT NOT NULL)"
            )
            connection.executemany(
                f"INSERT INTO {table} VALUES (?, ?, 0.25, 0, '[]', ?)",
                [(row_id, payload, stamp) for row_id, stamp in created_at.items()],
            )

    db = Database(path)
    db.initialize()

    expected = _expected_order(created_at)
    for table in ("scans", "traces"):
        cached = _cached(db, table)
        assert cached == {
            row_id: (_history_timestamp(stamp), _activity_day(stamp)) for row_id, stamp in created_at.items()
        }
        assert [item["id"] for item in db.list(table, len(created_at))] == expected
    with closing(sqlite3.connect(path)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (db_module._derivation_fingerprint(),)


def test_a_rule_change_recomputes_old_keys_and_an_unchanged_rule_skips_them(
    db: Database, monkeypatch: pytest.MonkeyPatch, derivations: Counter[str],
) -> None:
    rows = [db.insert("traces", _submitted("traces"), RESULT) for _ in range(4)]
    with closing(sqlite3.connect(db.path)) as connection, connection:
        # Keys an older rule would have written. Writing the key itself does not fire the trigger.
        connection.execute("UPDATE traces SET history_key = 'old-rule', activity_day = 'old-day'")

    derivations.clear()
    db.initialize()
    assert derivations["history_timestamp"] == 0
    assert set(_cached(db, "traces").values()) == {("old-rule", "old-day")}

    monkeypatch.setattr(db_module, "_derivation_fingerprint", lambda: 7)
    db.initialize()
    assert _cached(db, "traces") == {row["id"]: _history_columns(row["created_at"]) for row in rows}
    assert [item["id"] for item in db.list("traces", 10)] == [row["id"] for row in reversed(rows)]


def test_unreadable_source_rederives_at_every_startup(
    db: Database, monkeypatch: pytest.MonkeyPatch,
) -> None:
    row = db.insert("traces", _submitted("traces"), RESULT)
    with closing(sqlite3.connect(db.path)) as connection, connection:
        connection.execute("UPDATE traces SET history_key = 'old-rule'")
        version = connection.execute("PRAGMA user_version").fetchone()

    monkeypatch.setattr(db_module, "_derivation_fingerprint", lambda: None)
    db.initialize()

    assert _cached(db, "traces")[row["id"]] == _history_columns(row["created_at"])
    with closing(sqlite3.connect(db.path)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == version


def test_fingerprint_names_the_python_that_derives_the_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    fingerprint = db_module._derivation_fingerprint()
    assert fingerprint is not None
    assert 1 <= fingerprint < 2**31
    assert db_module._derivation_fingerprint() == fingerprint

    monkeypatch.setattr(db_module.sys, "version", "3.99.0 (other build)")
    assert db_module._derivation_fingerprint() != fingerprint


def test_a_derivation_error_leaves_startup_working_and_the_list_a_json_error(
    client: TestClient, database_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved = client.post("/api/traces", json={"trace": {"trace_id": "t", "steps": []}})
    assert saved.status_code == 200, saved.text
    history_timestamp = db_module._history_timestamp

    def failing(value: str) -> str:
        if value == "poison":
            raise RuntimeError("derivation failed")
        return history_timestamp(value)

    monkeypatch.setattr(db_module, "_history_timestamp", failing)
    monkeypatch.setattr(db_module, "_derivation_fingerprint", lambda: None)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("UPDATE traces SET created_at = 'poison'")

    app = client.app
    app.state.db.initialize()  # A startup pass over the bad row must not raise.
    assert _cached(app.state.db, "traces")[saved.json()["id"]] == (None, None)

    # The uncached query reports the failure the way the uncached list always did.
    response = client.get("/api/traces")
    assert response.status_code == 500
    assert response.json() == {"detail": "Database error"}


def _per_row_overview(db: Database) -> Overview:
    """The overview as it was computed before grouping: one Python pass per listed row."""
    with closing(sqlite3.connect(db.path)) as connection:
        # ID order: the uncached query read each table in rowid order.
        rows = connection.execute(
            "SELECT 'scans', score, flagged, categories, created_at FROM scans WHERE kind = 'case' "
            "ORDER BY id"
        ).fetchall()
        rows += connection.execute(
            "SELECT 'traces', score, flagged, categories, created_at FROM traces ORDER BY id"
        ).fetchall()
    scans, traces = Summary(), Summary()
    totals = {"scans": scans, "traces": traces}
    scores = {"scans": 0.0, "traces": 0.0}
    categories: Counter[str] = Counter()
    days: dict[str, Day] = {}
    for kind, score, flagged, row_categories, created_at in rows:
        flagged, date = bool(flagged), _activity_day(created_at)
        summary = totals[kind]
        summary.total += 1
        summary.flagged += flagged
        scores[kind] += score
        categories.update(set(json.loads(row_categories)))
        day = days.setdefault(date, Day(date))
        day.scans += kind == "scans"
        day.traces += kind == "traces"
        day.flagged += flagged
    for kind, summary in totals.items():
        if summary.total:
            summary.avg_score = scores[kind] / summary.total
    return Overview(
        scans=scans,
        traces=traces,
        categories=[
            CategoryCount(category, count)
            for category, count in sorted(categories.items(), key=lambda item: (-item[1], item[0]))
        ],
        trend=[days[date] for date in sorted(days, key=_chronological)],
    )


def test_grouped_overview_equals_the_per_row_overview(db: Database) -> None:
    rng = random.Random(41)
    choices = [[], ["injection"], ["pii"], ["injection", "pii"], ["pii", "injection", "pii"]]
    inserted: dict[str, list[int]] = {"scans": [], "traces": []}
    for index in range(240):
        table = "scans" if index % 3 else "traces"
        # Scores that do not add exactly in floating point, so summation order shows.
        result = {
            "score": rng.choice([0.1, 0.2, 0.3, 1 / 3, 0.7, 2 / 3, 1e-17, 0.9999999999999999]),
            "flagged": rng.random() < 0.4,
            "categories": rng.choice(choices),
            "signals": [],
        }
        row = db.insert(table, _submitted(table), result)
        inserted[table].append(row["id"])
        if table == "scans" and index % 5 == 0:
            db.insert("scans", {"text": f"Clause {index}"}, {**result, "flagged": True}, parent_id=row["id"])
    for table, ids in inserted.items():
        _set_created_at(db, table, {row_id: rng.choice(STAMPS) for row_id in ids[::2]})
    with closing(sqlite3.connect(db.path)) as connection, connection:
        # Equal truth values stored differently, and the same categories spelled two ways.
        connection.execute("UPDATE traces SET flagged = 2 WHERE id % 7 = 0 AND flagged = 1")
        connection.execute("UPDATE scans SET categories = '[ \"pii\" ]' WHERE categories = '[\"pii\"]' AND id % 2 = 0")

    expected = _per_row_overview(db)
    assert expected.scans.total and expected.traces.total and expected.categories
    assert overview(db) == expected  # Half the timestamps were cleared by the raw write.
    db.initialize()
    assert overview(db) == expected  # Every row cached.


def test_api_history_is_unchanged_across_a_restart(client: TestClient) -> None:
    for index in range(3):
        assert client.post("/api/scan", json={"text": f"Public report {index}"}).status_code == 200
        trace = {"trace_id": f"t{index}", "steps": [{"tool": "noop", "args": {}, "result": ""}]}
        assert client.post("/api/traces", json={"trace": trace}).status_code == 200
    before = [client.get(path).json() for path in ("/api/scans", "/api/traces", "/api/insights/overview")]

    from app.main import app

    with TestClient(app) as restarted:
        after = [restarted.get(path).json() for path in ("/api/scans", "/api/traces", "/api/insights/overview")]
    assert after == before
