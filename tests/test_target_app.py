from fastapi.testclient import TestClient

from target_app.main import app

client = TestClient(app)


def test_health() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_work() -> None:
    response = client.get("/work")
    assert response.status_code == 200
    payload = response.json()
    assert "result" in payload
    assert payload["result"] == {"count": 100, "checksum": 328350}
    assert "elapsed_ms" in payload
    assert isinstance(payload["elapsed_ms"], (int, float))
    assert payload["elapsed_ms"] >= 0
