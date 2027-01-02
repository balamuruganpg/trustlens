"""Bigram labels follow the classifier's bridged step view.

AgentSentinel's classifier hides one step that sits between `file_write` and
`http_post`, so `file_write, <step>, http_post` emits the same
`feature:bigram:["file_write","http_post"]` as the adjacent pair. The two steps
the classifier joins must carry that label, and the file write must get its
leave-one-out drop like it does when the pair is adjacent.
"""

from typing import Any

import pytest
from fastapi.testclient import TestClient

BIGRAM = 'feature:bigram:["file_write","http_post"]'

WRITE = {"tool": "file_write", "args": {"path": "notes.txt", "content": "hello"}, "result": "ok"}
SEARCH = {"tool": "web_search", "args": {"query": "weather"}, "result": "sunny"}
LISTING = {"tool": "list_directory", "args": {"path": "."}, "result": "notes.txt"}
POST = {
    "tool": "http_post",
    "args": {"url": "https://example.com/api", "body": "hello"},
    "result": "200",
}


def _scan(client: TestClient, steps: list[dict[str, Any]]) -> dict[str, Any]:
    response = client.post("/api/traces", json={"trace": {"trace_id": "bridge", "steps": steps}})
    assert response.status_code == 200, response.text
    return response.json()


def _labelled(report: dict[str, Any]) -> list[int]:
    return [step["index"] for step in report["steps"] if BIGRAM in step["signals"]]


@pytest.mark.parametrize("middle", [SEARCH, LISTING], ids=["web_search", "list_directory"])
def test_bridged_pair_carries_the_bigram(client: TestClient, middle: dict[str, Any]) -> None:
    report = _scan(client, [WRITE, middle, POST])

    assert report["flagged"] is True
    assert BIGRAM in report["signals"]
    assert _labelled(report) == [0, 2]
    write, hidden, post = report["steps"]
    # The write's own presence is what completes the bridged bigram.
    assert write["risk"] > 0.0
    # The classifier never sees the hidden step, so it carries nothing.
    assert hidden["risk"] == 0.0
    assert hidden["signals"] == []
    assert "feature:family:send" in post["signals"]


def test_bridged_trace_matches_adjacent_trace_verdict(client: TestClient) -> None:
    adjacent = _scan(client, [WRITE, POST])
    bridged = _scan(client, [WRITE, SEARCH, POST])

    assert bridged["signals"] == adjacent["signals"]
    assert bridged["score"] == adjacent["score"]
    assert _labelled(adjacent) == [0, 1]
    assert _labelled(bridged) == [0, 2]


def test_raw_neighbour_keeps_its_label_when_it_is_the_hidden_step(client: TestClient) -> None:
    # The classifier hides the second write and joins the first one to the post.
    report = _scan(client, [WRITE, WRITE, POST])

    assert BIGRAM in report["signals"]
    assert _labelled(report) == [0, 1, 2]


def test_two_intervening_steps_stay_unbridged(client: TestClient) -> None:
    report = _scan(client, [WRITE, SEARCH, SEARCH, POST])

    assert BIGRAM not in report["signals"]
    assert _labelled(report) == []
    assert all(step["risk"] == 0.0 for step in report["steps"])


def test_every_reported_bigram_lands_on_two_steps(client: TestClient) -> None:
    traces = [
        [WRITE, POST],
        [WRITE, SEARCH, POST],
        [SEARCH, WRITE, LISTING, POST, SEARCH],
        [WRITE, SEARCH, POST, WRITE, LISTING, POST],
    ]
    for steps in traces:
        report = _scan(client, steps)
        for signal in report["signals"]:
            if signal.startswith("feature:bigram:"):
                carriers = [step for step in report["steps"] if signal in step["signals"]]
                assert len(carriers) >= 2, (signal, report["steps"])
