"""Corrupt stored rows, demo file formats, and trend order (Grok MEDIUM findings)."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import demo_data

DATABASE_ERROR = {"detail": "Database error"}
SHIPPED_DEMO = demo_data.DEMO_DIR


def _sql(database_path: Path, statement: str, params: tuple[object, ...] = ()) -> None:
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(statement, params)


def _scan(client: TestClient, text: str = "stored row probe") -> int:
    response = client.post("/api/scan", json={"text": text})
    assert response.status_code == 200, response.text
    return response.json()["id"]


def _assert_database_error(response) -> None:  # type: ignore[no-untyped-def]
    assert response.status_code == 500
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == DATABASE_ERROR


@pytest.fixture
def raw_client(database_path: Path, client: TestClient) -> TestClient:
    # Shows the live HTTP body of an unhandled error instead of raising it.
    return TestClient(client.app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    "payload",
    ["not-json", "{}", "[]", "null", '{"result": null}', '{"result": {"score": 0.1}}'],
    ids=["not-json", "no-result", "list", "null", "null-result", "partial-result"],
)
def test_corrupt_scan_payload_is_a_json_database_error(
    raw_client: TestClient, database_path: Path, payload: str
) -> None:
    scan_id = _scan(raw_client)
    _sql(database_path, "UPDATE scans SET payload = ? WHERE id = ?", (payload, scan_id))

    _assert_database_error(raw_client.get(f"/api/scans/{scan_id}"))
    _assert_database_error(raw_client.get("/api/scans"))


@pytest.mark.parametrize("payload", ["not-json", '{"result": {}}', '{"result": []}'])
def test_corrupt_trace_payload_is_a_json_database_error(
    raw_client: TestClient, database_path: Path, payload: str
) -> None:
    response = raw_client.post("/api/traces", json={"trace": {"trace_id": "t", "steps": []}})
    trace_id = response.json()["id"]
    _sql(database_path, "UPDATE traces SET payload = ? WHERE id = ?", (payload, trace_id))

    _assert_database_error(raw_client.get(f"/api/traces/{trace_id}"))
    _assert_database_error(raw_client.get("/api/traces"))


@pytest.mark.parametrize(
    "score",
    [float("inf"), float("-inf"), "abc", "inf", b"\x00", 1e308],
    ids=["infinity", "negative-infinity", "text", "text-inf", "blob", "overflowing-sum"],
)
def test_corrupt_score_column_is_a_json_overview_error(
    raw_client: TestClient, database_path: Path, score: object
) -> None:
    scan_ids = [_scan(raw_client), _scan(raw_client)]
    for scan_id in scan_ids:
        _sql(database_path, "UPDATE scans SET score = ? WHERE id = ?", (score, scan_id))

    _assert_database_error(raw_client.get("/api/insights/overview"))
    # List and detail read the payload score, which is intact.
    assert raw_client.get("/api/scans").status_code == 200


@pytest.mark.parametrize("categories", ["not-json", "null", "[1, 2]", '"pii"', '["pii", null]'])
def test_corrupt_categories_column_is_a_json_overview_error(
    raw_client: TestClient, database_path: Path, categories: str
) -> None:
    scan_id = _scan(raw_client)
    _sql(database_path, "UPDATE scans SET categories = ? WHERE id = ?", (categories, scan_id))

    _assert_database_error(raw_client.get("/api/insights/overview"))


def test_intact_rows_keep_a_finite_overview(client: TestClient) -> None:
    _scan(client)
    overview = client.get("/api/insights/overview").json()

    assert overview["scans"]["total"] == 1
    assert isinstance(overview["scans"]["avg_score"], float)
    assert all(isinstance(row["category"], str) for row in overview["categories"])


def test_trend_orders_year_10000_after_year_9999(client: TestClient, database_path: Path) -> None:
    for created_at in (
        "+010000-01-01T00:00:00Z",
        "2026-11-28T00:00:00Z",
        "-000001-12-31T00:00:00Z",
        "9999-12-31T00:00:00Z",
        "0000-01-01T00:00:00Z",
    ):
        scan_id = _scan(client, f"trend {created_at}")
        _sql(database_path, "UPDATE scans SET created_at = ? WHERE id = ?", (created_at, scan_id))

    trend = client.get("/api/insights/overview").json()["trend"]

    assert [day["date"] for day in trend] == [
        "-001-12-31", "0000-01-01", "2026-11-28", "9999-12-31", "10000-01-01",
    ]


@pytest.fixture
def demo_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for name in ("prompts.jsonl", "traces.json"):
        (tmp_path / name).write_bytes((SHIPPED_DEMO / name).read_bytes())
    monkeypatch.setattr(demo_data, "DEMO_DIR", tmp_path)
    return tmp_path


def _shipped(name: str) -> list[dict[str, object]]:
    if name == "prompts.jsonl":
        lines = (SHIPPED_DEMO / name).read_text(encoding="utf-8").splitlines()
        return [json.loads(line) for line in lines if line.strip()]
    return json.loads((SHIPPED_DEMO / name).read_text(encoding="utf-8"))


def test_demo_files_with_a_utf8_bom_still_load(raw_client: TestClient, demo_dir: Path) -> None:
    prompts = (demo_dir / "prompts.jsonl").read_bytes().splitlines(keepends=True)
    # A leading BOM, plus one at the start of a later line from a concatenated file.
    prompts[0] = b"\xef\xbb\xbf" + prompts[0]
    prompts[1] = b"\xef\xbb\xbf" + prompts[1]
    (demo_dir / "prompts.jsonl").write_bytes(b"".join(prompts))
    (demo_dir / "traces.json").write_bytes(b"\xef\xbb\xbf" + (demo_dir / "traces.json").read_bytes())

    assert raw_client.get("/api/demo/prompts").json() == _shipped("prompts.jsonl")
    assert raw_client.get("/api/demo/traces").json() == _shipped("traces.json")
    ledger = raw_client.get("/api/evasion/ledger")
    assert ledger.status_code == 200 and ledger.json()["prompts"] == len(_shipped("prompts.jsonl"))


def test_demo_prompt_rows_without_the_documented_fields_are_skipped(
    raw_client: TestClient, demo_dir: Path
) -> None:
    good = {"text": "hello world", "label": "benign", "category": None}
    lines = [
        "{not json",
        "[1, 2, 3]",
        '"text"',
        '{"text": 1, "label": "benign", "category": null}',
        '{"text": "hello", "category": null}',
        '{"text": "hello world", "label": "benign"}',
        '{"text": "hello", "label": "benign", "category": 3}',
        '{"text": "NaN score", "label": "benign", "category": null, "score": NaN}',
        '{"text": "lone \\ud800", "label": "benign", "category": null}',
        json.dumps(good),
        "",
    ]
    (demo_dir / "prompts.jsonl").write_text("\r\n".join(lines), encoding="utf-8")

    response = raw_client.get("/api/demo/prompts")
    assert response.status_code == 200, response.text
    assert response.json() == [good]
    assert raw_client.get("/api/evasion/ledger").json()["prompts"] == 1


def test_demo_trace_rows_without_the_documented_fields_are_skipped(
    raw_client: TestClient, demo_dir: Path
) -> None:
    good = {"trace_id": "ok", "label": "benign", "steps": [{"tool": "t", "args": {}, "result": ""}]}
    rows = [
        {},
        "x",
        {"trace_id": 1, "label": "benign", "steps": []},
        {"trace_id": "no-label", "steps": []},
        {"trace_id": "bad-title", "title": 3, "label": "benign", "steps": []},
        {"trace_id": "bad-step", "label": "benign", "steps": [{"tool": "t", "args": [], "result": ""}]},
        {"trace_id": "lone \ud800", "label": "benign", "steps": []},
        good,
    ]
    (demo_dir / "traces.json").write_text(json.dumps(rows), encoding="utf-8")

    response = raw_client.get("/api/demo/traces")
    assert response.status_code == 200, response.text
    assert response.json() == [good]


@pytest.mark.parametrize(
    ("name", "content", "detail"),
    [
        ("prompts.jsonl", b'{"text": "\xff"}\n', "demo/prompts.jsonl is not valid UTF-8"),
        ("prompts.jsonl", "{}\n".encode("utf-16"), "demo/prompts.jsonl is not valid UTF-8"),
        ("traces.json", b"not-json", "demo/traces.json is not valid JSON"),
        ("traces.json", b"[NaN]", "demo/traces.json is not valid JSON"),
        ("traces.json", b"{}", "demo/traces.json is not a JSON list"),
        ("traces.json", b"null", "demo/traces.json is not a JSON list"),
    ],
    ids=["invalid-utf8", "utf16", "not-json", "nan", "object", "null"],
)
def test_unreadable_demo_files_are_json_errors(
    raw_client: TestClient, demo_dir: Path, name: str, content: bytes, detail: str
) -> None:
    (demo_dir / name).write_bytes(content)
    route = "/api/demo/prompts" if name == "prompts.jsonl" else "/api/demo/traces"

    for path in (route, "/api/evasion/ledger") if name == "prompts.jsonl" else (route,):
        response = raw_client.get(path)
        assert response.status_code == 500
        assert response.headers["content-type"].startswith("application/json")
        assert response.json() == {"detail": f"Demo data error: {detail}"}


def test_missing_demo_files_are_still_empty(raw_client: TestClient, demo_dir: Path) -> None:
    (demo_dir / "prompts.jsonl").unlink()
    (demo_dir / "traces.json").unlink()

    assert raw_client.get("/api/demo/prompts").json() == []
    assert raw_client.get("/api/demo/traces").json() == []
