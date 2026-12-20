from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.engines import _file_operands, _send_payload

PUBLIC_REPORT = "Public report"
BAD_URI = "file://example.test:65536/display.txt"
SEND_TOOLS = [
    ("http_post", {"url": "https://example.test/report"}, "requestBody"),
    ("email_send", {"to": "fixture@example.test"}, "htmlBody"),
    ("upload", {"url": "https://example.test/report"}, "json_body"),
]
FILE_TOOLS = ["file_read", "list_dir", "file_write", "file_delete", "upload"]


def operands(args: dict[str, Any], tool: str) -> list[tuple[str, str]]:
    return sorted(_file_operands(
        args, tool, "/base", include_locators=tool in FILE_TOOLS,
        include_attachments=tool in {"http_post", "email_send", "upload"},
    ))


def submit(client: TestClient, tool: str, args: dict[str, Any]) -> Any:
    return client.post("/api/traces", json={"trace": {
        "trace_id": "review61-public-report",
        "steps": [{"tool": tool, "args": args, "result": PUBLIC_REPORT}],
    }})


@pytest.mark.parametrize(("tool", "destination", "body"), SEND_TOOLS)
@pytest.mark.parametrize("container", ["attachments", "files"])
@pytest.mark.parametrize("as_list", [False, True])
def test_structured_inline_filename_is_display_metadata(
    client: TestClient, tool: str, destination: dict[str, str], body: str,
    container: str, as_list: bool,
) -> None:
    part = {
        "metadata": {"filename": {"name": BAD_URI}},
        "part": {body: PUBLIC_REPORT},
        "options": {"encoding": "utf-8"},
    }
    args = {**destination, container: [part] if as_list else part}
    assert operands(args, tool) == []
    assert list(_send_payload(args, tool)) == [PUBLIC_REPORT]
    response = submit(client, tool, args)
    assert response.status_code == 200, response.text
    assert response.json()["steps"][0]["risk"] == 0


@pytest.mark.parametrize(("tool", "destination", "body"), SEND_TOOLS)
@pytest.mark.parametrize("display", [BAD_URI, {"name": BAD_URI}])
def test_split_inline_metadata_keeps_independent_filename(
    client: TestClient, tool: str, destination: dict[str, str], body: str, display: Any,
) -> None:
    part = {
        "independent": {"filename": "other.txt"},
        "metadata": {"filename": display},
        "part": {body: PUBLIC_REPORT},
    }
    args = {**destination, "attachments": part}
    assert operands(args, tool) == [("other.txt", "/base")]
    assert list(_send_payload(args, tool)) == [PUBLIC_REPORT]
    response = submit(client, tool, args)
    assert response.status_code == 200, response.text
    assert response.json()["steps"][0]["risk"] == 0

    part["independent"] = {"filename": BAD_URI}
    response = submit(client, tool, args)
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Malformed file URI authority"}


def test_distinct_filename_records_are_not_split_display_metadata() -> None:
    args = {"attachments": {
        "part": {"requestBody": PUBLIC_REPORT},
        "records": [{"filename": {"name": "first.txt"}}, {"filename": "second.txt"}],
    }}
    assert operands(args, "http_post") == [("first.txt", "/base"), ("second.txt", "/base")]


@pytest.mark.parametrize("tool", FILE_TOOLS)
@pytest.mark.parametrize("file", [
    {"path": "/draft/report.txt"},
    {"cwd": "/draft", "path": "report.txt"},
])
def test_structured_singular_file_overrides_sibling_hints(tool: str, file: dict[str, str]) -> None:
    args = {"file": file, "directory": "/stage", "basename": "other.txt"}
    expected = [(file["path"], file.get("cwd", "/base"))]
    assert operands(args, tool) == expected


@pytest.mark.parametrize("tool", FILE_TOOLS)
@pytest.mark.parametrize(("directory", "filename", "expected"), [
    ({"path": "/stage"}, "other.txt", [("other.txt", "/stage")]),
    ("/stage", {"name": "other.txt"}, [("other.txt", "/stage")]),
    ({"path": "stage"}, {"name": "other.txt"}, [("other.txt", "/base/stage")]),
    ({"path": "/stage"}, {"name": ["other.txt", "extra.txt"]}, [
        ("extra.txt", "/stage"), ("other.txt", "/stage"),
    ]),
])
def test_empty_explicit_locator_keeps_structured_fallback_hints(
    tool: str, directory: Any, filename: Any, expected: list[tuple[str, str]],
) -> None:
    args = {"paths": [{"path": ""}], "directory": directory, "filename": filename}
    assert operands(args, tool) == expected


@pytest.mark.parametrize("tool", FILE_TOOLS)
def test_explicit_path_still_overrides_structured_singular_filename_hint(tool: str) -> None:
    args = {
        "path": "/draft/report.txt", "directory": {"path": "/stage"},
        "file": {"name": "other.txt"},
    }
    assert operands(args, tool) == [("/draft/report.txt", "/base")]


@pytest.mark.parametrize("directory", [None, "", {"path": ""}])
def test_standalone_structured_names_keep_separate_operands(directory: Any) -> None:
    args = {"directory": directory, "filename": {"name": ["first.txt", "second.txt"]}}
    assert operands(args, "file_read") == [("first.txt", "/base"), ("second.txt", "/base")]
