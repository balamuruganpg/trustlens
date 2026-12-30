"""Read the repository's demo data on demand.

A missing file is an empty set. A row without the documented fields is left
out, so one bad row does not empty a picker. A file that is not UTF-8, or a
``traces.json`` that is not a JSON list, raises ``DemoDataError``, which the
API returns as a JSON 500. A UTF-8 BOM, including one at the start of a later
JSONL line (concatenated Windows-saved files), is ignored.
"""

import json
from pathlib import Path
from typing import Any

DEMO_DIR = Path(__file__).resolve().parents[2] / "demo"

_BOM = "﻿"


class DemoDataError(Exception):
    """A demo file exists but cannot be read as UTF-8 JSON."""


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not valid JSON")


def _decode(text: str) -> Any:
    # NaN and Infinity are not JSON and cannot be written back in a response.
    return json.loads(text, parse_constant=_reject_constant)


def _read(name: str) -> str | None:
    try:
        raw = (DEMO_DIR / name).read_bytes()
    except FileNotFoundError:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DemoDataError(f"demo/{name} is not valid UTF-8") from exc


def _encodable(value: object) -> bool:
    """No string or key holds an unpaired surrogate, which UTF-8 cannot encode."""
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, str):
            if any("\ud800" <= character <= "\udfff" for character in item):
                return False
        elif isinstance(item, dict):
            pending.extend(item.keys())
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return True


def _is_prompt(row: object) -> bool:
    return (
        isinstance(row, dict)
        and isinstance(row.get("text"), str)
        and isinstance(row.get("label"), str)
        and "category" in row
        and (row["category"] is None or isinstance(row["category"], str))
        and _encodable(row)
    )


def _is_step(step: object) -> bool:
    return (
        isinstance(step, dict)
        and isinstance(step.get("tool"), str)
        and isinstance(step.get("args"), dict)
        and isinstance(step.get("result"), str)
    )


def _is_trace(row: object) -> bool:
    return (
        isinstance(row, dict)
        and isinstance(row.get("trace_id"), str)
        and isinstance(row.get("label"), str)
        and isinstance(row.get("title", ""), str)
        and isinstance(row.get("steps"), list)
        and all(_is_step(step) for step in row["steps"])
        and _encodable(row)
    )


def prompts() -> list[dict[str, Any]]:
    text = _read("prompts.jsonl")
    if text is None:
        return []
    rows = []
    # JSON strings cannot hold a raw CR or LF, so these are the only line breaks.
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = line.lstrip(_BOM)
        if not line.strip():
            continue
        try:
            row = _decode(line)
        except (ValueError, RecursionError):
            continue
        if _is_prompt(row):
            rows.append(row)
    return rows


def traces() -> list[dict[str, Any]]:
    text = _read("traces.json")
    if text is None:
        return []
    try:
        rows = _decode(text.lstrip(_BOM))
    except (ValueError, RecursionError) as exc:
        raise DemoDataError("demo/traces.json is not valid JSON") from exc
    if not isinstance(rows, list):
        raise DemoDataError("demo/traces.json is not a JSON list")
    return [row for row in rows if _is_trace(row)]
