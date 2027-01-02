"""Deeply nested trace arguments return JSON 422, not a plain-text 500.

`json.loads` accepts about ten thousand levels of nesting. The recursive
argument walkers hit Python's recursion limit near one thousand, and that
used to surface as an unhandled `RecursionError`.
"""

import pytest
from fastapi.testclient import TestClient

DETAIL = "Trace arguments are nested too deeply to scan"


def _nested(kind: str, depth: int) -> str:
    if kind == "dict":
        return '{"x":' * depth + "1" + "}" * depth
    return '{"x":' + "[" * depth + "1" + "]" * depth + "}"


def _post(client: TestClient, tool: str, args: str):
    body = (
        '{"trace":{"trace_id":"deep","steps":['
        f'{{"tool":"{tool}","args":{args},"result":"ok"}}]}}}}'
    )
    return client.post(
        "/api/traces", content=body, headers={"content-type": "application/json"}
    )


@pytest.mark.parametrize("kind", ["dict", "list"])
@pytest.mark.parametrize("depth", [1500, 5000])
@pytest.mark.parametrize("tool", ["shell", "file_write", "http_post"])
def test_deep_arguments_are_a_json_422_and_not_stored(
    client: TestClient, kind: str, depth: int, tool: str
) -> None:
    response = _post(client, tool, _nested(kind, depth))
    assert response.status_code == 422
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {"detail": DETAIL}
    assert client.get("/api/traces").json() == {"items": []}


def test_nesting_past_the_json_limit_stays_a_json_400(client: TestClient) -> None:
    response = _post(client, "shell", _nested("list", 20000))
    assert response.status_code == 400
    assert response.json() == {"detail": "There was an error parsing the body"}


@pytest.mark.parametrize("kind", ["dict", "list"])
def test_moderate_nesting_still_scans(client: TestClient, kind: str) -> None:
    response = _post(client, "shell", _nested(kind, 200))
    assert response.status_code == 200
    assert [step["index"] for step in response.json()["steps"]] == [0]


def test_deep_sub_agent_step_chains_still_scan(client: TestClient) -> None:
    # Child steps are walked iteratively, so a chain whose JSON nests past the
    # recursion limit (about 1,200 levels here) keeps working.
    inner = '{"tool":"shell","args":{"command":"ls"},"result":"r"}'
    for _ in range(400):
        inner = f'{{"tool":"agent","args":{{"steps":[{inner}]}},"result":"r"}}'
    response = client.post(
        "/api/traces",
        content=f'{{"trace":{{"trace_id":"chain","steps":[{inner}]}}}}',
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200
    assert [step["tool"] for step in response.json()["steps"]] == ["agent"]
