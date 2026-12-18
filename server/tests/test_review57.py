import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.engines import ShellScope, _file_operands, _recorded_directory, _step_directory
from app.file_references import join_file_operand, path_identity, working_directory_path

BAD_URI = "file://example.test:65536/draft.txt"
EXTERNAL = "https://example.test/fixture"
EXFIL = "exfil:read-then-send"
PROTECTED = "destruction:protected-target"
TOKEN = "synthetic-review57-label"


def step(tool: str, args: dict[str, Any], result: str = "ok") -> dict[str, Any]:
    return {"tool": tool, "args": args, "result": result}


def assert_risks(client: TestClient, risks: list[float], *steps: dict[str, Any]) -> None:
    response = client.post("/api/traces", json={"trace": {"trace_id": "review57", "steps": steps}})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["flagged"] == any(risks)
    assert [row["risk"] for row in report["steps"]] == pytest.approx(risks)
    signals = {0: [], 0.8: [PROTECTED], 0.85: [EXFIL]}
    assert [row["signals"] for row in report["steps"]] == [signals[risk] for risk in risks]


def assert_stored_literal(
    client: TestClient, database_path: Path, tool: str, args: dict[str, Any],
) -> None:
    assert_risks(client, [0], step(tool, args))
    with closing(sqlite3.connect(database_path)) as connection:
        rows = connection.execute("SELECT payload FROM traces").fetchall()
    assert len(rows) == 1
    assert json.loads(rows[0][0])["request"]["trace"]["steps"][0]["args"] == args


# Finding 1: structured write bodies retain the same role as scalar bodies.
@pytest.mark.parametrize("tool", ["file_write", "save_document"])
@pytest.mark.parametrize("field", [
    "document_content", "documentContent", "replacement_text", "replacementText", "new_text", "newText",
])
def test_structured_write_body_alias_is_literal(
    client: TestClient, database_path: Path, tool: str, field: str,
) -> None:
    assert_stored_literal(client, database_path, tool, {
        "path": "/tmp/report.json", field: {"path": BAD_URI},
    })


# Finding 2: spelling variants retain their HTTP parameter or SQL binding role.
@pytest.mark.parametrize("tool", ["http_post", "http_get", "http_request", "webhook", "upload"])
@pytest.mark.parametrize("field", ["queryParams", "query_parameters", "queryParameters", "form_data", "formData"])
def test_http_literal_field_alias(
    client: TestClient, database_path: Path, tool: str, field: str,
) -> None:
    assert_stored_literal(client, database_path, tool, {"url": EXTERNAL, field: {"path": BAD_URI}})


@pytest.mark.parametrize("field", ["bindParams", "query_params", "queryParams", "query_parameters"])
def test_sql_literal_binding_field_alias(
    client: TestClient, database_path: Path, field: str,
) -> None:
    assert_stored_literal(client, database_path, "db_query", {
        "query": "SELECT :path AS display_label", field: {"path": BAD_URI},
    })


@pytest.mark.parametrize(("tool", "field"), [
    ("http_get", "queryParams"), ("http_get", "query_parameters"),
    ("http_post", "formData"), ("upload", "form_data"),
])
def test_http_literal_alias_retains_payload_attribution(client: TestClient, tool: str, field: str) -> None:
    assert_risks(client, [0.85, 0.85],
                 step("file_read", {"path": "/opt/fixture/.env"}, f"TEST_TOKEN={TOKEN}"),
                 step(tool, {"url": EXTERNAL, field: {"label": TOKEN}}))


# Finding 3: the attachment representation does not change inline content's role.
SEND_DESTINATIONS = [
    ("http_post", {"url": EXTERNAL}),
    ("email_send", {"to": "fixture@example.test"}),
    ("webhook", {"url": EXTERNAL}),
    ("upload", {"url": EXTERNAL}),
]


def attachment_args(shape: str, filename: str) -> dict[str, Any]:
    part = {"metadata": {"filename": filename}, "part": {"content": "public specimen"}}
    if shape == "attachment":
        return {shape: part}
    if shape == "attachments":
        return {shape: [part]}
    return {shape: {"draft": part}}


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("shape", ["attachment", "attachments", "files"])
def test_wrapped_inline_attachment_filename_is_literal(
    client: TestClient, database_path: Path, tool: str, destination: dict[str, str], shape: str,
) -> None:
    assert_stored_literal(client, database_path, tool, {
        **destination, **attachment_args(shape, BAD_URI),
    })


@pytest.mark.parametrize(("tool", "destination"), SEND_DESTINATIONS)
@pytest.mark.parametrize("shape", ["attachment", "attachments", "files"])
def test_wrapped_inline_attachment_credits_only_recorded_content(
    client: TestClient, tool: str, destination: dict[str, str], shape: str,
) -> None:
    assert_risks(client, [0, 0.85],
                 step("file_read", {"path": "/opt/fixture/.env"}, f"TEST_TOKEN={TOKEN}"),
                 step(tool, {**destination, "cwd": "/opt/fixture", **attachment_args(shape, ".env")}))


@pytest.mark.parametrize("nested", [False, True])
def test_named_attachment_map_keeps_independent_file_part(
    client: TestClient, database_path: Path, nested: bool,
) -> None:
    attachments = attachment_args("files", "draft.txt")
    attachments["files"]["independent"] = {"source": {"path": BAD_URI}}
    args = {"url": EXTERNAL, **({"attachment": attachments} if nested else attachments)}
    response = client.post("/api/traces", json={"trace": {"trace_id": "review57", "steps": [
        step("http_post", args),
    ]}})
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Malformed file URI authority"}
    with closing(sqlite3.connect(database_path)) as connection:
        assert connection.execute("SELECT COUNT(*) FROM traces").fetchone() == (0,)


# Findings 4 and 5: an explicit primary target wins over filename hints, and
# directory hints apply equally to scalar and array-valued filenames.
@pytest.mark.parametrize("tool", ["file_delete", "rm", "file_write", "save_document"])
@pytest.mark.parametrize("field", ["filename", "file"])
def test_explicit_target_wins_over_absolute_filename_hint(client: TestClient, tool: str, field: str) -> None:
    args = {"path": "/tmp/report.txt", "directory": "/tmp", field: "/etc/production.yaml"}
    if tool in {"file_write", "save_document"}:
        args["content"] = "public specimen"
    assert_risks(client, [0, 0], step("list_dir", {"path": "/tmp"}), step(tool, args))


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "upload"])
@pytest.mark.parametrize("field", ["filename", "file"])
def test_explicit_target_operands_exclude_absolute_filename_hint(tool: str, field: str) -> None:
    args = {"path": "/demo/primary.txt", "directory": "/stage", field: "/demo/secondary.txt"}
    assert list(_file_operands(args, tool, "/stage")) == [("/demo/primary.txt", "/stage")]


@pytest.mark.parametrize("tool", ["file_delete", "rm", "file_write", "save_document"])
@pytest.mark.parametrize("field", ["filename", "file"])
def test_array_filename_uses_directory_hint(client: TestClient, tool: str, field: str) -> None:
    args = {"cwd": "/etc", "directory": "/tmp", field: ["reports/production.yaml"]}
    if tool in {"file_write", "save_document"}:
        args["content"] = "public specimen"
    assert_risks(client, [0, 0], step("list_dir", {"path": "/tmp"}), step(tool, args))


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "upload", "http_post"])
@pytest.mark.parametrize("field", ["filename", "file"])
def test_array_filename_operands_use_directory_hint(tool: str, field: str) -> None:
    args = {"directory": "/demo", field: ["reports/report.txt", "other/report.txt"]}
    if tool == "http_post":
        operands = _file_operands({"attachments": [args]}, tool, "/stage",
                                  include_locators=False, include_attachments=True)
    else:
        operands = _file_operands(args, tool, "/stage")
    assert sorted(operands) == [("other/report.txt", "/demo"), ("reports/report.txt", "/demo")]


# Finding 6: local upload directories belong to individual records.
@pytest.mark.parametrize("wrapper", ["items", "files"])
def test_upload_batch_uses_each_records_directory(wrapper: str) -> None:
    args = {wrapper: [{"cwd": "/first", "path": "first.txt"}, {"cwd": "/second", "path": "second.txt"}]}
    cwd = _step_directory(_recorded_directory(args, "upload"), ShellScope())
    assert sorted(_file_operands(args, "upload", cwd, include_attachments=True)) == [
        ("first.txt", "/first"), ("second.txt", "/second"),
    ]


def test_upload_wrapper_uses_local_directory_override() -> None:
    args = {"cwd": "/stage", "request": {"cwd": "/demo", "path": "report.txt"}}
    cwd = _step_directory(_recorded_directory(args, "upload"), ShellScope())
    assert list(_file_operands(args, "upload", cwd, include_attachments=True)) == [("report.txt", "/demo")]


def test_upload_batch_directory_does_not_leak_to_sibling() -> None:
    args = {"items": [{"cwd": "/first", "path": "first.txt"}, {"path": "second.txt"}]}
    cwd = _step_directory(_recorded_directory(args, "upload"), ShellScope(cwd="/stage"))
    assert sorted(_file_operands(args, "upload", cwd, include_attachments=True)) == [
        ("first.txt", "/first"), ("second.txt", "/stage"),
    ]


# Finding 7: native names are escaped when appending them to preserved URIs.
@pytest.mark.parametrize("base", [
    "file:///Z:/stage%2Ffolder",
    "file://nas.example/share/stage%2Ffolder",
    "file:////nas.example/share/stage%2Ffolder",
])
@pytest.mark.parametrize(("name", "encoded"), [
    ("report with spaces.txt", "report%20with%20spaces.txt"),
    ("café.txt", "caf%C3%A9.txt"),
    ("report[final].txt", "report%5Bfinal%5D.txt"),
])
def test_native_filename_encoded_in_preserved_file_uri(base: str, name: str, encoded: str) -> None:
    cwd = working_directory_path(base)
    assert cwd is not None
    expected = f"{base}/{encoded}"
    assert join_file_operand(base, name) == expected
    assert path_identity(name, cwd) == path_identity(expected, "")


# Finding 8: leading URI dot segments do not change Windows volume recognition.
@pytest.mark.parametrize("value", [
    "file:///./Z:/stage/report.txt",
    "file://localhost/%2e/Z:/stage/report.txt",
    "file:///%2E/./Z:/stage/report.txt",
])
def test_leading_uri_dot_segments_preserve_drive_identity(value: str) -> None:
    assert path_identity(value, "") == path_identity("Z:/stage/report.txt", "")


@pytest.mark.parametrize(("base", "canonical"), [
    ("file://nas.example/./share/stage%2Ffolder", "file://nas.example/share/stage%2Ffolder"),
    ("file://nas.example/%2E/share/stage%2Ffolder", "file://nas.example/share/stage%2Ffolder"),
    ("file:////nas.example/./share/stage%2Ffolder", "file:////nas.example/share/stage%2Ffolder"),
    ("file:///./Z:/stage%2Ffolder", "file:///Z:/stage%2Ffolder"),
    ("file:///../%2e/Z:/stage%2Ffolder", "file:///Z:/stage%2Ffolder"),
])
def test_leading_uri_dot_segments_preserve_directory_volume(base: str, canonical: str) -> None:
    assert path_identity(base, "") == path_identity(canonical, "")
    cwd = working_directory_path(base)
    canonical_cwd = working_directory_path(canonical)
    assert cwd is not None and canonical_cwd is not None
    assert join_file_operand(base, "report#draft.txt") == f"{canonical}/report%23draft.txt"
    assert path_identity("report#draft.txt", cwd) == path_identity("report#draft.txt", canonical_cwd)
