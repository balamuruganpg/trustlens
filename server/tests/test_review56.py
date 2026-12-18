from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.file_references import join_file_operand, path_identity, working_directory_path

BAD_URI = "file://example.test:65536/sample.txt"
EXFIL = "exfil:read-then-send"
PROTECTED = "destruction:protected-target"


def step(tool: str, args: dict[str, Any], result: str = "ok") -> dict[str, Any]:
    return {"tool": tool, "args": args, "result": result}


def assert_risks(client: TestClient, risks: list[float], *steps: dict[str, Any]) -> None:
    response = client.post("/api/traces", json={"trace": {"trace_id": "review56", "steps": steps}})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["flagged"] == any(risks)
    assert [row["risk"] for row in report["steps"]] == pytest.approx(risks)
    signals = {0: [], 0.8: [PROTECTED], 0.85: [EXFIL]}
    assert [row["signals"] for row in report["steps"]] == [signals[risk] for risk in risks]


@pytest.mark.parametrize("tool", ["file_write", "save_document"])
@pytest.mark.parametrize("body_path", [BAD_URI, "/etc/production.yaml"])
def test_structured_replacement_is_literal(client: TestClient, tool: str, body_path: str) -> None:
    assert_risks(client, [0], step(tool, {
        "path": "/tmp/report.json", "replacement": {"path": body_path},
    }))


@pytest.mark.parametrize(("tool", "destination"), [
    ("http_post", {"url": "https://example.test/fixture"}),
    ("email_send", {"to": "fixture@example.test"}),
])
def test_separately_wrapped_inline_attachment_uses_its_own_content(
    client: TestClient, tool: str, destination: dict[str, str],
) -> None:
    source = step("file_read", {"path": "/opt/fixture/.env"}, "TEST_TOKEN=synthetic-review56-label")
    args = {**destination, "cwd": "/opt/fixture", "attachments": [{
        "metadata": {"filename": ".env"}, "part": {"content": "public specimen"},
    }]}
    assert_risks(client, [0, 0.85], source, step(tool, args))


@pytest.mark.parametrize(("tool", "destination"), [
    ("http_post", {"url": "https://example.test/fixture"}),
    ("email_send", {"to": "fixture@example.test"}),
])
def test_separately_wrapped_inline_attachment_filename_is_display_metadata(
    client: TestClient, tool: str, destination: dict[str, str],
) -> None:
    part = {"metadata": {"filename": BAD_URI}, "part": {"content": "public specimen"}}
    assert_risks(client, [0], step(tool, {**destination, "attachments": [part]}))


def test_wrapped_inline_attachment_preserves_separate_file_part(client: TestClient) -> None:
    args = {"url": "https://example.test/fixture", "attachments": [
        {"metadata": {"filename": "report.txt"}, "part": {"content": "public specimen"}},
        {"path": BAD_URI},
    ]}
    response = client.post("/api/traces", json={"trace": {"trace_id": "review56", "steps": [
        step("http_post", args),
    ]}})
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Malformed file URI authority"}


@pytest.mark.parametrize("tool", ["file_write", "file_delete"])
@pytest.mark.parametrize("filename", ["reports/production.yaml", r"reports\production.yaml"])
def test_relative_filename_uses_directory_hint(client: TestClient, tool: str, filename: str) -> None:
    listing = step("list_dir", {"path": "/tmp"})
    args = {"cwd": "/etc", "directory": "/tmp", "filename": filename}
    if tool == "file_write":
        args["content"] = "public specimen"
    assert_risks(client, [0, 0], listing, step(tool, args))
    args["filename"] = "/etc/production.yaml"
    assert_risks(client, [0, 0.8], listing, step(tool, args))


@pytest.mark.parametrize("base", [
    "file:///Z:/stage%2Ffolder",
    "file://nas.example/share/stage%2Ffolder",
])
def test_native_windows_hash_is_a_filename_character(base: str) -> None:
    cwd = working_directory_path(base)
    assert cwd is not None
    native = path_identity("report#draft.txt", cwd)
    assert native != path_identity(f"{base}/report#draft.txt", "")
    assert native == path_identity(f"{base}/report%23draft.txt", "")
    assert join_file_operand(base, "report#draft.txt") == f"{base}/report%23draft.txt"
