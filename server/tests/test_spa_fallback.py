import pytest
from fastapi.testclient import TestClient

from app import main

pytestmark = pytest.mark.skipif(
    not main._FRONTEND_DIST.is_dir(), reason="web/dist not built; SPA fallback is not registered"
)


@pytest.mark.parametrize("path", ["/scan", "/traces", "/compare", "/evasion", "/no/such/page"])
def test_unmatched_get_and_head_receive_the_app_shell(client: TestClient, path: str) -> None:
    get = client.get(path)
    assert get.status_code == 200
    assert get.headers["content-type"].startswith("text/html")
    assert get.text.lstrip().lower().startswith("<!doctype html>")
    head = client.head(path)
    assert head.status_code == 200
    assert head.headers["content-type"].startswith("text/html")


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
@pytest.mark.parametrize("path", ["/scan", "/compare", "/no/such/page"])
def test_unmatched_non_get_stays_json_404(client: TestClient, method: str, path: str) -> None:
    response = client.request(method, path)
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"detail": "Not Found"}


def test_unknown_api_paths_stay_json_404(client: TestClient) -> None:
    for method in ("GET", "POST"):
        response = client.request(method, "/api/no-such-route")
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
