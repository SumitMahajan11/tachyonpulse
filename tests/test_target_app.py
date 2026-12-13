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


def test_cpu_smoke() -> None:
    response = client.get("/cpu", params={"iterations": 1000})
    assert response.status_code == 200
    payload = response.json()
    assert payload["iterations"] == 1000
    assert isinstance(payload["checksum"], int)
    assert isinstance(payload["elapsed_ms"], (int, float))
    assert payload["elapsed_ms"] >= 0


def test_block_smoke() -> None:
    response = client.get("/block", params={"duration_ms": 10})
    assert response.status_code == 200
    payload = response.json()
    assert payload["blocked_ms"] == 10.0
    assert isinstance(payload["elapsed_ms"], (int, float))
    assert payload["elapsed_ms"] >= 8.0
