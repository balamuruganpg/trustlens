import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.engines import _file_operands
from app.file_references import join_file_operand, path_identity, working_directory_path

BAD_URI = "file://example.test:65536/draft.txt"
EXTERNAL = "https://example.test/fixture"
EXFIL = "exfil:read-then-send"
TOKEN = "synthetic-review58-label"
HTTP_TOOLS = ["http_get", "http_post", "http_request", "webhook", "upload"]
SEND_DESTINATIONS = [
    (tool, {"url": EXTERNAL}) for tool in HTTP_TOOLS if tool != "http_get"
] + [("email_send", {"to": "fixture@example.test"})]


def step(tool: str, args: dict[str, Any], result: str = "ok") -> dict[str, Any]:
    return {"tool": tool, "args": args, "result": result}


def submit(client: TestClient, *steps: dict[str, Any]) -> Any:
    return client.post("/api/traces", json={"trace": {"trace_id": "review58", "steps": steps}})


def assert_risks(client: TestClient, risks: list[float], *steps: dict[str, Any]) -> None:
    response = submit(client, *steps)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["flagged"] == any(risks)
    assert [row["risk"] for row in report["steps"]] == pytest.approx(risks)
    assert [row["signals"] for row in report["steps"]] == [[EXFIL] if risk else [] for risk in risks]


def assert_stored_literal(
    client: TestClient, database_path: Path, tool: str, args: dict[str, Any],
) -> None:
    assert_risks(client, [0], step(tool, args))
    with closing(sqlite3.connect(database_path)) as connection:
        rows = connection.execute("SELECT payload FROM traces").fetchall()
    assert len(rows) == 1
    assert json.loads(rows[0][0])["request"]["trace"]["steps"][0]["args"] == args


def read_fixture(path: str) -> dict[str, Any]:
    return step("file_read", {"path": path}, f"TEST_TOKEN={TOKEN}")


# Finding 1: structured data aliases have the same roles as their controls.
@pytest.mark.parametrize("tool", ["file_write", "save_document"])
@pytest.mark.parametrize("field", ["file_content", "fileContent", "file_contents", "fileContents"])
def test_write_body_alias_is_literal(client: TestClient, database_path: Path, tool: str, field: str) -> None:
    assert_stored_literal(client, database_path, tool, {"path": "/tmp/report.json", field: {"path": BAD_URI}})


@pytest.mark.parametrize("field", ["html_body", "htmlBody", "text_body", "textBody", "html", "text"])
def test_email_body_alias_is_literal(client: TestClient, database_path: Path, field: str) -> None:
    assert_stored_literal(client, database_path, "email_send", {
        "to": "fixture@example.test", field: {"path": BAD_URI},
    })


@pytest.mark.parametrize("tool", HTTP_TOOLS)
@pytest.mark.parametrize("field", [
    "request_headers", "requestHeaders", "request_data", "requestData", "json_body", "jsonBody",
    "headers", "request_body", "json",
])
def test_http_data_alias_is_literal(client: TestClient, database_path: Path, tool: str, field: str) -> None:
    assert_stored_literal(client, database_path, tool, {"url": EXTERNAL, field: {"path": BAD_URI}})


@pytest.mark.parametrize("field", ["bind_parameters", "bindParameters", "bind_params", "bindParams"])
def test_sql_binding_alias_is_literal(client: TestClient, database_path: Path, field: str) -> None:
    assert_stored_literal(client, database_path, "db_query", {
        "query": "SELECT :path AS display_label", field: {"path": BAD_URI},
    })


@pytest.mark.parametrize(("tool", "destination", "field"), [
    ("email_send", {"to": "fixture@example.test"}, "htmlBody"),
    ("email_send", {"to": "fixture@example.test"}, "text_body"),
    ("http_post", {"url": EXTERNAL}, "requestHeaders"),
    ("http_request", {"url": EXTERNAL}, "request_data"),
    ("webhook", {"url": EXTERNAL}, "jsonBody"),
])
def test_send_alias_retains_data_attribution(
    client: TestClient, tool: str, destination: dict[str, str], field: str,
) -> None:
    assert_risks(client, [0.85, 0.85], read_fixture("/opt/fixture/.env"),
                 step(tool, {**destination, field: {"label": TOKEN}}))


# Finding 2: a direct plural object can hold one separately wrapped inline part.
def inline_part(filename: str) -> dict[str, Any]:
    return {"metadata": {"filename": filename}, "part": {"content": "public specimen"}}


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("container", ["attachments", "files"])
def test_direct_plural_inline_part_is_literal(
    client: TestClient, database_path: Path, tool: str, destination: dict[str, str], container: str,
) -> None:
    assert_stored_literal(client, database_path, tool, {**destination, container: inline_part(BAD_URI)})


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("container", ["attachments", "files"])
def test_direct_plural_inline_part_credits_only_content(
    client: TestClient, tool: str, destination: dict[str, str], container: str,
) -> None:
    assert_risks(client, [0, 0.85], read_fixture("/opt/fixture/.env"),
                 step(tool, {**destination, "cwd": "/opt/fixture", container: inline_part(".env")}))


@pytest.mark.parametrize("container", ["attachments", "files"])
def test_plural_named_map_still_validates_independent_file(client: TestClient, container: str) -> None:
    response = submit(client, step("http_post", {"url": EXTERNAL, container: {
        "inline": inline_part("draft.txt"), "independent": {"path": BAD_URI},
    }}))
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Malformed file URI authority"}


# Finding 3: request-local directories resolve only attachments in that wrapper.
@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
def test_attachment_inherits_request_directory(tool: str, destination: dict[str, str]) -> None:
    args = {**destination, "cwd": "/stage", "request": {"cwd": "/draft", "attachments": [{"path": "report.txt"}]}}
    assert list(_file_operands(args, tool, "/stage", include_locators=tool == "upload", include_attachments=True)) == [
        ("report.txt", "/draft"),
    ]


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
def test_attachment_request_directory_controls_source_credit(
    client: TestClient, tool: str, destination: dict[str, str],
) -> None:
    args = {**destination, "cwd": "/stage", "request": {"cwd": "/draft", "attachments": [{"path": ".env"}]}}
    assert_risks(client, [0, 0.85], read_fixture("/stage/.env"), step(tool, args))
    assert_risks(client, [0.85, 0.85], read_fixture("/draft/.env"), step(tool, args))


def test_request_directory_does_not_leak_to_sibling_attachment() -> None:
    args = {"requests": [
        {"cwd": "../draft", "attachments": [{"path": "first.txt"}]},
        {"attachments": [{"path": "second.txt"}]},
    ]}
    assert sorted(_file_operands(args, "http_post", "/stage", include_locators=False, include_attachments=True)) == [
        ("first.txt", "/draft"), ("second.txt", "/stage"),
    ]


# Finding 4: explicit upload files override sibling filename hints.
@pytest.mark.parametrize("files", ["/draft/report.txt", ["/draft/report.txt"], ["/draft/report.txt", "/draft/notes.txt"]])
def test_upload_files_override_filename_hints(files: str | list[str]) -> None:
    args = {"files": files, "directory": "/stage", "filename": "other.txt"}
    expected = files if isinstance(files, list) else [files]
    assert list(_file_operands(args, "upload", "/base", include_attachments=True)) == [
        (path, "/base") for path in expected
    ]


@pytest.mark.parametrize("files", ["/tmp/report.txt", ["/tmp/report.txt"]])
def test_upload_files_do_not_credit_filename_hint(client: TestClient, files: str | list[str]) -> None:
    assert_risks(client, [0, 0.85], read_fixture("/opt/fixture/.env"), step("upload", {
        "url": EXTERNAL, "files": files, "directory": "/opt/fixture", "filename": ".env",
    }))


# Finding 5: the hinted directory supplies the Windows volume for filenames.
@pytest.mark.parametrize("tool", ["file_read", "list_dir", "file_write", "file_delete", "upload", "http_post", "webhook", "email_send"])
@pytest.mark.parametrize("field", ["filename", "file", "file_name", "relative"])
@pytest.mark.parametrize(("directory", "filename", "target"), [
    ("D:/draft", "/report.txt", "D:/report.txt"),
    ("D:/draft", "D:notes/report.txt", "D:/draft/notes/report.txt"),
    ("//nas.example/share/draft", r"\report.txt", "//nas.example/share/report.txt"),
    ("file:///D:/draft", r"\report.txt", "D:/report.txt"),
    ("file://nas.example/share/draft", r"\report.txt", "//nas.example/share/report.txt"),
])
def test_filename_hint_resolves_windows_volume(tool: str, field: str, directory: str, filename: str, target: str) -> None:
    args = {"directory": directory, field: filename}
    if tool in {"http_post", "webhook", "email_send"}:
        operands = _file_operands({"attachments": [args]}, tool, "Z:/stage", include_locators=False, include_attachments=True)
    else:
        operands = _file_operands(args, tool, "Z:/stage", include_attachments=tool == "upload")
    assert [path_identity(name, cwd) for name, cwd in operands] == [path_identity(target, "")]


@pytest.mark.parametrize(("filename", "target"), [("E:/report.txt", "E:/report.txt"), ("//other.example/share/report.txt", "//other.example/share/report.txt"), ("file:///tmp/report.txt", "/tmp/report.txt")])
def test_fully_qualified_filename_keeps_its_location(filename: str, target: str) -> None:
    operands = _file_operands({"directory": "D:/draft", "filename": filename}, "file_read", "Z:/stage")
    assert [path_identity(name, cwd) for name, cwd in operands] == [path_identity(target, "")]


# Finding 6: URI dot segments are removed within a drive or share before identity selection.
@pytest.mark.parametrize(("base", "target"), [
    ("file:///Z:/staging%2Ffolder", "Z:/report.txt"),
    ("file:/Z:/staging%2Ffolder", "Z:/report.txt"),
    ("file://localhost/Z:/staging%2Ffolder", "Z:/report.txt"),
    ("file:///Z:/staging%5Cfolder", "Z:/report.txt"),
    ("file://nas.example/share/staging%2Ffolder", "//nas.example/share/report.txt"),
    ("file:////nas.example/share/staging%2Ffolder", "//nas.example/share/report.txt"),
    ("file://nas.example/share/staging%5Cfolder", "//nas.example/share/report.txt"),
])
@pytest.mark.parametrize("operand", ["../report.txt", "../../report.txt", "%2e%2e/report.txt"])
def test_explicit_file_uri_identity_after_encoded_segment_removed(base: str, target: str, operand: str) -> None:
    explicit = path_identity(f"{base}/{operand}", "")
    assert explicit == path_identity(target, "")
    if not operand.startswith("%"):
        assert explicit == path_identity(join_file_operand(base, operand), "")


@pytest.mark.parametrize("base", ["file:///Z:", "file://nas.example/share", "file:////nas.example/share"])
def test_remaining_encoded_segment_keeps_volume_and_uri_identity(base: str) -> None:
    explicit = path_identity(f"{base}/staging%2Ffolder/../../other%5Cfolder/report.txt", "")
    expected = path_identity(f"{base}/other%5Cfolder/report.txt", "")
    assert explicit == expected
    assert explicit is not None and explicit.kind == "uri"


# Finding 7: preserve native filename punctuation and encoding in non-Windows URIs.
@pytest.mark.parametrize("base", [
    "file:///tmp/stage%2Ffolder", "file://localhost/tmp/stage%2Ffolder", "file:/tmp/stage%2Ffolder",
    "file://nas.example:80/share/stage", "file://user@nas.example/share/stage", "file:///tmp/stage%25folder",
])
@pytest.mark.parametrize(("name", "encoded"), [
    ("report#draft.txt", "report%23draft.txt"), ("report?draft.txt", "report%3Fdraft.txt"),
    ("report with spaces.txt", "report%20with%20spaces.txt"), ("café.txt", "caf%C3%A9.txt"),
    ("report%2Fname.txt", "report%252Fname.txt"),
])
def test_native_name_encoded_in_preserved_non_windows_uri(base: str, name: str, encoded: str) -> None:
    expected = f"{base}/{encoded}"
    cwd = working_directory_path(base)
    assert cwd is not None
    assert join_file_operand(base, name) == expected
    assert path_identity(name, cwd) == path_identity(expected, "")
