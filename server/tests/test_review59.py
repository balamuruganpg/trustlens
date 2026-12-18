from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.engines import _file_operands

BAD_URI = "file://example.test:65536/draft.txt"
SEND_DESTINATIONS = [
    ("http_post", {"url": "https://example.test/report"}),
    ("email_send", {"to": "fixture@example.test"}),
]


def inline_part(filename: str) -> dict[str, Any]:
    return {
        "metadata": {"filename": filename},
        "part": {"content": "Public report"},
        "headers": {"Content-Type": "text/plain"},
    }


def submit(client: TestClient, tool: str, args: dict[str, Any]) -> Any:
    return client.post("/api/traces", json={"trace": {
        "trace_id": "review59-public-report",
        "steps": [{"tool": tool, "args": args, "result": "ok"}],
    }})


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("container", ["attachments", "files"])
def test_direct_inline_part_with_headers_accepts_literal_filename(
    client: TestClient, tool: str, destination: dict[str, str], container: str,
) -> None:
    args = {**destination, container: inline_part(BAD_URI)}
    response = submit(client, tool, args)
    assert response.status_code == 200, response.text
    assert response.json()["steps"][0]["risk"] == 0
    assert list(_file_operands(args, tool, "/base", include_locators=False, include_attachments=True)) == []


@pytest.mark.parametrize("field", ["independent", "files"])
def test_direct_inline_part_with_headers_still_checks_independent_file(
    client: TestClient, field: str,
) -> None:
    response = submit(client, "http_post", {
        "url": "https://example.test/report",
        "attachments": {**inline_part("draft.txt"), field: {"path": BAD_URI}},
    })
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Malformed file URI authority"}


@pytest.mark.parametrize("files", [
    {"path": "/draft/report.txt"},
    [{"path": "/draft/report.txt"}],
    {"report": {"path": "/draft/report.txt"}},
    [inline_part("display.txt"), {"path": "/draft/report.txt"}],
])
def test_structured_upload_files_override_filename_hints(files: Any) -> None:
    args = {"files": files, "directory": "/stage", "filename": "other.txt"}
    assert list(_file_operands(args, "upload", "/base", include_attachments=True)) == [
        ("/draft/report.txt", "/base"),
    ]


def test_structured_upload_file_keeps_local_directory() -> None:
    args = {
        "files": [{"cwd": "/draft", "path": "report.txt"}],
        "directory": "/stage",
        "filename": "other.txt",
    }
    assert list(_file_operands(args, "upload", "/base", include_attachments=True)) == [
        ("report.txt", "/draft"),
    ]


@pytest.mark.parametrize("files", [[], {}, [{"path": ""}], inline_part("display.txt")])
def test_upload_filename_hint_survives_without_explicit_file_operands(files: Any) -> None:
    args = {"files": files, "directory": "/stage", "filename": "other.txt"}
    assert list(_file_operands(args, "upload", "/base", include_attachments=True)) == [
        ("other.txt", "/stage"),
    ]
