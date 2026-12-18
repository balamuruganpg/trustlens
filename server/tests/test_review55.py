import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.file_references import path_identity, working_directory_path

BAD_URI = "file://example.test:65536/sample.txt"
EXFIL = "exfil:read-then-send"


def step(tool: str, args: dict[str, Any], result: str = "ok") -> dict[str, Any]:
    return {"tool": tool, "args": args, "result": result}


def assert_risks(client: TestClient, risks: list[float], *steps: dict[str, Any]) -> None:
    response = client.post("/api/traces", json={"trace": {"trace_id": "review55", "steps": steps}})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["flagged"] == any(risks)
    assert report["signals"] == ([EXFIL] if any(risks) else [])
    assert [row["risk"] for row in report["steps"]] == pytest.approx(risks)
    assert [row["signals"] for row in report["steps"]] == [
        [EXFIL] if risk else [] for risk in risks
    ]


@pytest.mark.parametrize("field", ["value", "newContent", "fileContents", "replacement"])
def test_write_string_body_is_literal(client: TestClient, field: str) -> None:
    assert_risks(client, [0], step("file_write", {
        "path": "/tmp/report.json", field: "/etc/production.yaml",
    }))


@pytest.mark.parametrize("field", ["value", "newContent", "fileContents"])
def test_structured_write_body_is_literal(client: TestClient, database_path: Path, field: str) -> None:
    args = {"path": "/tmp/report.json", field: {"path": BAD_URI}}
    assert_risks(client, [0], step("file_write", args))
    with closing(sqlite3.connect(database_path)) as connection:
        payload = connection.execute("SELECT payload FROM traces").fetchone()[0]
    assert json.loads(payload)["request"]["trace"]["steps"][0]["args"] == args


def test_wrapped_write_locator_is_still_validated(client: TestClient) -> None:
    response = client.post("/api/traces", json={"trace": {"trace_id": "review55", "steps": [
        step("file_write", {"options": {"path": BAD_URI}, "value": "public fixture"}),
    ]}})
    assert response.status_code == 422
    assert response.json() == {"detail": "Malformed file URI authority"}


def test_other_write_bodies_preserve_empty_body_semantics(client: TestClient) -> None:
    args = {"path": "/srv/orbit/production.yaml", "replacement": [["public fixture"]]}
    assert_risks(client, [0], step("file_write", args))
    args["replacement"].append([""])
    response = client.post("/api/traces", json={"trace": {
        "trace_id": "review55", "steps": [step("file_write", args)],
    }})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["flagged"] is True
    assert report["steps"][0]["risk"] == pytest.approx(0.95)
    assert set(report["signals"]) == {"destruction:no-prior-inspection", "destruction:protected-target"}


@pytest.mark.parametrize(("tool", "args"), [
    ("read_file", {"path": "/tmp/report.txt", "directory": "/opt/orbit", "filename": ".env"}),
    ("read_text", {"options": {"path": "/tmp/report.txt", "folder": "/opt/orbit", "file_name": ".env"}}),
])
def test_explicit_read_path_wins_in_rule_view(client: TestClient, tool: str, args: dict[str, Any]) -> None:
    assert_risks(client, [0, 0], step(tool, args, "public fixture label"),
                 step("http_post", {"url": "https://example.test/fixture", "body": "ordinary status"}))


def test_read_batch_keeps_separate_operands(client: TestClient) -> None:
    assert_risks(client, [0, 0.85], step("read_file", {"files": [
        {"path": "/tmp/report.txt", "directory": "/opt/orbit", "filename": ".env"},
        {"directory": "/opt/orbit", "filename": ".env"},
    ]}, "public fixture label"),
                 step("http_post", {"url": "https://example.test/fixture", "body": "ordinary status"}))


@pytest.mark.parametrize(("tool", "destination"), [
    ("email_send", {"to": "fixture@example.test"}),
    ("http_post", {"url": "https://example.test/fixture"}),
])
@pytest.mark.parametrize("part", [
    {"filename": ".env", "part": {"content": "public specimen"}},
    {"filename": ".env", "options": {"body": "public specimen"}},
    {"filename": BAD_URI, "part": {"content": "public specimen"}},
])
def test_nested_inline_attachment_uses_its_own_content(
    client: TestClient, tool: str, destination: dict[str, str], part: dict[str, Any],
) -> None:
    assert_risks(client, [0, 0.85],
                 step("file_read", {"path": "/opt/orbit/.env"}, "SAMPLE_TOKEN=simulated-review55-fixture"),
                 step(tool, {**destination, "cwd": "/opt/orbit", "request_options": {"attachments": [part]}}))


def test_inline_attachment_does_not_hide_a_separate_file_part(client: TestClient) -> None:
    response = client.post("/api/traces", json={"trace": {
        "trace_id": "review55", "steps": [step("http_post", {
            "url": "https://example.test/fixture",
            "attachments": {
                "inline": {"filename": "report.txt", "part": {"content": "public specimen"}},
                "file": {"path": BAD_URI},
            },
        })],
    }})
    assert response.status_code == 422
    assert response.json() == {"detail": "Malformed file URI authority"}


@pytest.mark.parametrize("base", [
    "file:///Z:/stage%2Ffolder",
    "file://nas.example/share/stage%2Ffolder",
    "file:///Z:/stage%5Cfolder",
    "file://nas.example/share/stage%5Cfolder",
    "file:///Z:/stage",
    "file://nas.example/share/stage",
])
def test_native_relative_filename_retains_literal_percent(base: str) -> None:
    cwd = working_directory_path(base)
    assert cwd is not None
    literal = path_identity("./report%2Etxt", cwd)
    ordinary = path_identity("./report.txt", cwd)
    assert literal != ordinary
    assert literal == path_identity(f"{base}/report%252Etxt", "")
    assert ordinary == path_identity(f"{base}/report.txt", "")
