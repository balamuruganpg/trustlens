import pytest
from fastapi.testclient import TestClient

GET_ROUTES = [
    "/api/health",
    "/api/scans",
    "/api/traces",
    "/api/insights/overview",
    "/api/demo/prompts",
    "/api/demo/traces",
    "/api/evasion/ledger",
]


@pytest.mark.parametrize("path", GET_ROUTES)
def test_head_on_documented_get_routes_matches_get_without_a_body(
    client: TestClient, path: str
) -> None:
    get = client.get(path)
    head = client.head(path)
    assert get.status_code == 200
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["content-type"] == get.headers["content-type"]
    assert head.headers["content-length"] == str(len(get.content))


def test_head_on_stored_rows_and_unknown_paths_mirrors_get(client: TestClient) -> None:
    scan_id = client.post("/api/scan", json={"text": "hello"}).json()["id"]
    assert client.head(f"/api/scans/{scan_id}").status_code == 200
    for path in ("/api/scans/999999", "/api/no-such-route", "/api/scan", "/api"):
        get = client.get(path)
        head = client.head(path)
        assert head.status_code == get.status_code, path
        assert head.content == b"", path
    # Writes are untouched: HEAD never reaches a POST handler.
    assert len(client.get("/api/scans").json()) == 1


def test_non_head_methods_are_unchanged(client: TestClient) -> None:
    # POST on a GET-only route keeps the catch-all's JSON 404, as before.
    post = client.post("/api/health")
    assert post.status_code == 404
    assert post.json() == {"detail": "Not Found"}
    assert client.get("/api/health").json()
