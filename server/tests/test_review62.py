from typing import Any

import pytest

from app.engines import _file_operands, _send_payload
from app.file_references import path_identity


@pytest.mark.parametrize(("tool", "body"), [
    ("http_post", "requestBody"),
    ("email_send", "htmlBody"),
    ("upload", "json_body"),
])
@pytest.mark.parametrize("container", ["attachments", "files"])
@pytest.mark.parametrize("independent", [False, True])
def test_equivalent_inline_filename_aliases_are_display_metadata(
    tool: str, body: str, container: str, independent: bool,
) -> None:
    for filename in ("display.txt", {"name": "display.txt"}):
        part: dict[str, Any] = {
            "metadata": {"filename": filename, "basename": "display.txt"},
            "part": {body: "Public report"},
        }
        if independent:
            part["independent"] = {"filename": "notes.txt"}
        args = {container: part}
        assert sorted(_file_operands(
            args, tool, "/base", include_locators=tool == "upload", include_attachments=True,
        )) == ([("notes.txt", "/base")] if independent else [])
        assert list(_send_payload(args, tool)) == ["Public report"]


def test_equal_filenames_in_distinct_records_keep_both_operands() -> None:
    args = {"attachments": {
        "part": {"requestBody": "Public report"},
        "records": [{"filename": {"name": "display.txt"}}, {"basename": "display.txt"}],
    }}
    assert sorted(_file_operands(
        args, "http_post", "/base", include_locators=False, include_attachments=True,
    )) == [("display.txt", "/base"), ("display.txt", "/base")]


@pytest.mark.parametrize("tool", ["file_read", "list_dir", "file_write", "file_delete", "upload"])
@pytest.mark.parametrize("filename", ["/stage/report.txt", "report.txt"])
def test_equivalent_directory_aliases_pair_with_filename_hint(tool: str, filename: str) -> None:
    for directory in (
        {"path": "/stage"},
        {"path": "/stage", "directory": "/stage"},
        {"directory": {"path": "/stage"}, "PATH": "/stage"},
    ):
        args = {"paths": [{"path": ""}], "directory": directory, "filename": filename}
        operands = list(_file_operands(args, tool, "/base", include_attachments=tool == "upload"))
        assert operands == [(filename, "/stage")]
        assert [path_identity(name, cwd).path for name, cwd in operands] == ["/stage/report.txt"]


def test_conflicting_directory_values_are_not_coalesced() -> None:
    args = {
        "paths": [{"path": ""}],
        "directory": {"path": "/stage", "directory": "/draft"},
        "filename": "/stage/report.txt",
    }
    assert sorted(_file_operands(args, "file_read", "/base")) == [
        ("/stage", "/base"), ("/stage/report.txt", "/base"),
    ]
