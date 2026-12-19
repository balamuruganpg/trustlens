from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.engines import _file_operands, _send_payload

BAD_URI = "file://example.test:65536/draft.txt"
PUBLIC_REPORT = "Public report"
SEND_DESTINATIONS = [
    ("http_post", {"url": "https://example.test/report"}),
    ("email_send", {"to": "fixture@example.test"}),
    ("upload", {"url": "https://example.test/report"}),
]


def submit(client: TestClient, tool: str, args: dict[str, Any]) -> Any:
    return client.post("/api/traces", json={"trace": {
        "trace_id": "review60-public-report",
        "steps": [{"tool": tool, "args": args, "result": PUBLIC_REPORT}],
    }})


def assert_stored_report(client: TestClient, tool: str, args: dict[str, Any]) -> None:
    response = submit(client, tool, args)
    assert response.status_code == 200, response.text
    assert response.json()["steps"][0]["risk"] == 0
    assert response.json()["steps"][0]["signals"] == []
    assert len(client.get("/api/traces").json()["items"]) == 1


def send_operands(args: dict[str, Any], tool: str) -> list[tuple[str, str]]:
    return list(_file_operands(
        args, tool, "/base", include_locators=tool == "upload", include_attachments=True,
    ))


# Finding 1: display metadata and inline content can have separate wrappers.
@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("container", ["attachments", "files"])
@pytest.mark.parametrize("wrappers", [
    {"part": {"content": PUBLIC_REPORT}, "options": {"encoding": "utf-8"}},
    {"options": {"body": PUBLIC_REPORT}},
    {"part": {"content": PUBLIC_REPORT}, "independent": {"path": "/draft/notes.txt"}},
])
def test_direct_plural_inline_metadata_preserves_independent_files(
    client: TestClient, tool: str, destination: dict[str, str], container: str,
    wrappers: dict[str, Any],
) -> None:
    args = {**destination, container: {
        "metadata": {"filename": BAD_URI},
        "headers": {"Content-Type": "text/plain"},
        **wrappers,
    }}
    assert_stored_report(client, tool, args)
    expected = [("/draft/notes.txt", "/base")] if "independent" in wrappers else []
    assert send_operands(args, tool) == expected
    assert PUBLIC_REPORT in _send_payload(args, tool)


@pytest.mark.parametrize("metadata_wrapper", ["metadata", "description"])
def test_inline_metadata_does_not_remove_upload_fallback(metadata_wrapper: str) -> None:
    args = {
        "files": {
            metadata_wrapper: {"filename": "display.txt"},
            "part": {"content": PUBLIC_REPORT},
            "options": {"encoding": "utf-8"},
        },
        "directory": "/stage",
        "filename": "other.txt",
    }
    assert send_operands(args, "upload") == [("other.txt", "/stage")]


def test_named_map_keeps_file_backed_record_separate_from_inline_record() -> None:
    args = {"attachments": {
        "inline": {"filename": "display.txt", "content": PUBLIC_REPORT},
        "independent": {"filename": "other.txt"},
    }}
    assert send_operands(args, "http_post") == [("other.txt", "/base")]


def test_named_map_keeps_multiple_file_records_separate_from_inline_content() -> None:
    args = {"attachments": {
        "inline": {"content": PUBLIC_REPORT},
        "records": [{"filename": "first.txt"}, {"filename": "second.txt"}],
    }}
    assert sorted(send_operands(args, "http_post")) == [("first.txt", "/base"), ("second.txt", "/base")]


# Finding 2: body aliases count as inline content and retain their payload.
@pytest.mark.parametrize(("tool", "destination", "field"), [
    ("email_send", {"to": "fixture@example.test"}, "text_body"),
    ("email_send", {"to": "fixture@example.test"}, "htmlBody"),
    ("http_post", {"url": "https://example.test/report"}, "requestBody"),
    ("upload", {"url": "https://example.test/report"}, "json_body"),
])
@pytest.mark.parametrize("wrapped", [False, True])
def test_attachment_body_alias(
    client: TestClient, tool: str, destination: dict[str, str], field: str, wrapped: bool,
) -> None:
    part = {"filename": BAD_URI, field: PUBLIC_REPORT}
    if wrapped:
        part = {"metadata": {"filename": BAD_URI}, "options": {field: PUBLIC_REPORT}}
    args = {**destination, "attachments": [part]}
    assert_stored_report(client, tool, args)
    assert send_operands(args, tool) == []
    assert list(_send_payload(args, tool)) == [PUBLIC_REPORT]


@pytest.mark.parametrize(("tool", "field"), [
    ("email_send", "subject"), ("http_post", "requestHeaders"), ("http_post", "queryParams"),
])
def test_nonbody_metadata_preserves_file_operand(tool: str, field: str) -> None:
    args = {"attachments": [{"filename": "report.txt", field: PUBLIC_REPORT}]}
    assert send_operands(args, tool) == [("report.txt", "/base")]


# Finding 3: structured explicit locators have the same precedence as strings.
@pytest.mark.parametrize("field", ["files", "paths", "targets"])
@pytest.mark.parametrize("as_list", [False, True])
def test_structured_explicit_write_target_overrides_sibling_hints(
    client: TestClient, field: str, as_list: bool,
) -> None:
    path = {"path": "/tmp/report.txt"}
    args = {
        field: [path] if as_list else path,
        "root": "/etc",
        "basename": "production.yaml",
        "content": PUBLIC_REPORT,
    }
    assert_stored_report(client, "file_write", args)
    assert list(_file_operands(args, "file_write", "/base")) == [("/tmp/report.txt", "/base")]


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "upload"])
@pytest.mark.parametrize("field", ["paths", "targets"])
@pytest.mark.parametrize("as_list", [False, True])
def test_structured_explicit_paths_override_filename_lists(tool: str, field: str, as_list: bool) -> None:
    path = {"path": "/draft/report.txt"}
    args = {
        field: [path] if as_list else path,
        "folder": "/stage",
        "file_name": ["other.txt", "extra.txt"],
    }
    assert list(_file_operands(args, tool, "/base", include_attachments=tool == "upload")) == [
        ("/draft/report.txt", "/base"),
    ]


# Finding 4: sibling filename and directory hints can themselves be structured.
@pytest.mark.parametrize("files", [{"path": "/draft/report.txt"}, "/draft/report.txt"])
@pytest.mark.parametrize("hints", [
    {"directory": "/stage", "filename": {"name": "other.txt"}},
    {"directory": "/stage", "file_name": {"name": ["other.txt", "extra.txt"]}},
    {"directory": {"path": "/stage"}, "filename": "other.txt"},
])
def test_explicit_upload_files_override_structured_hints(files: Any, hints: dict[str, Any]) -> None:
    assert send_operands({"files": files, **hints}, "upload") == [("/draft/report.txt", "/base")]


def test_empty_structured_locator_preserves_filename_hint() -> None:
    args = {"paths": [{"path": ""}], "folder": "/stage", "file_name": "other.txt"}
    assert send_operands(args, "upload") == [("other.txt", "/stage")]


def test_explicit_path_keeps_independent_wrapper_operands() -> None:
    args = {
        "paths": {"cwd": "/draft", "path": "report.txt"},
        "filename": {"name": "other.txt"},
        "independent": {"cwd": "/archive", "path": "notes.txt"},
    }
    assert sorted(send_operands(args, "upload")) == [("notes.txt", "/archive"), ("report.txt", "/draft")]
