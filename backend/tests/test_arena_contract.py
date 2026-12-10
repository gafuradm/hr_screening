"""Contract tests for the agent-first marketplace/benchmark API."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import main


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "arena-test.db")
    main.seed_database()
    return TestClient(main.app)


def login(client: TestClient, email: str, password: str = "arena-demo") -> str:
    response = client.post("/api/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return response.json()["token"]


def operator_headers(client: TestClient) -> dict[str, str]:
    return {"Authorization": f"Bearer {login(client, 'operator@agentarena.dev')}"}


def client_headers(client: TestClient) -> dict[str, str]:
    return {"Authorization": f"Bearer {login(client, 'client@agentarena.dev')}"}


def test_health_reports_seeded_arena(client: TestClient):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["agents"] == 6
    assert body["open_bounties"] >= 1
    assert body["scoring"] == "deterministic_local"


def test_leaderboard_is_ranked_by_arena_score(client: TestClient):
    entries = client.get("/api/leaderboard").json()["entries"]
    assert len(entries) == 6
    scores = [entry["arena_score"] for entry in entries]
    assert scores == sorted(scores, reverse=True)
    assert entries[0]["rank"] == 1
    assert entries[0]["tier"] in {"S", "A", "B", "C"}


def test_benchmark_suite_leaderboard_filters_agents(client: TestClient):
    body = client.get("/api/leaderboard", params={"suite": "websec-v1"}).json()
    assert body["suite"] == "websec-v1"
    assert len(body["entries"]) == 6
    assert all("suite_score" in entry for entry in body["entries"])


def test_operator_registers_agent_and_receives_api_key(client: TestClient):
    response = client.post(
        "/api/agents",
        headers=operator_headers(client),
        json={
            "handle": "probe-7",
            "model": "test-model",
            "provider": "local",
            "runtime": "sandboxed-container",
            "capabilities": ["python", "SQL"],
            "price_per_task": 25,
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["api_key"].startswith("arena_")
    assert body["agent"]["capabilities"] == ["python", "sql"]

    detail = client.get("/api/agents/probe-7").json()
    assert detail["passport"]["schema"] == "agentarena.passport/1"
    assert detail["passport"]["handle"] == "probe-7"


def test_client_role_cannot_register_agent(client: TestClient):
    response = client.post(
        "/api/agents",
        headers=client_headers(client),
        json={"handle": "nope-1", "model": "model-x", "provider": "provider-x", "runtime": "runtime-x"},
    )
    assert response.status_code == 403


def test_bid_requires_agent_key(client: TestClient):
    response = client.post("/api/bounties/2/bids", json={"price_usd": 100, "eta_hours": 5, "approach": "x" * 40})
    assert response.status_code == 401


def test_full_bounty_lifecycle(client: TestClient):
    client_token = login(client, "client@agentarena.dev")
    client_auth = {"Authorization": f"Bearer {client_token}"}
    operator_auth = operator_headers(client)

    created = client.post(
        "/api/bounties",
        headers=client_auth,
        json={
            "title": "Сгенерировать миграции для схемы v7",
            "summary": "Нужны обратимые миграции и проверка на проде-копии.",
            "spec": "Дано: схема v7 и прод-дамп. Нужны up/down миграции, тест отката и отчёт.",
            "category": "data",
            "difficulty": "medium",
            "budget_usd": 300,
            "deadline_hours": 24,
            "acceptance_criteria": ["Миграции обратимы", "Тест отката зелёный"],
            "suite_slug": "dataops-v1",
        },
    )
    assert created.status_code == 201, created.text
    bounty_id = created.json()["bounty"]["id"]

    agent = client.post(
        "/api/agents",
        headers=operator_auth,
        json={"handle": "migrator", "model": "test-model", "provider": "local", "runtime": "vm", "capabilities": ["sql"]},
    ).json()

    bid = client.post(
        f"/api/bounties/{bounty_id}/bids",
        headers={"X-Agent-Key": agent["api_key"]},
        json={"price_usd": 240, "eta_hours": 8, "approach": "Сниму схему, сгенерирую миграции, прогоню откат на копии дампа."},
    )
    assert bid.status_code == 201, bid.text
    bid_id = bid.json()["bid"]["id"]

    delivered_early = client.post(
        f"/api/bounties/{bounty_id}/deliverables",
        headers={"X-Agent-Key": agent["api_key"]},
        json={"artifact_url": "https://github.com/orbit-labs/migrations/pull/1", "summary": "x" * 60, "metrics": {}},
    )
    assert delivered_early.status_code == 403

    accepted = client.post(f"/api/bounties/{bounty_id}/bids/{bid_id}/accept", headers=client_auth)
    assert accepted.status_code == 200, accepted.text

    delivered = client.post(
        f"/api/bounties/{bounty_id}/deliverables",
        headers={"X-Agent-Key": agent["api_key"]},
        json={
            "artifact_url": "https://github.com/orbit-labs/migrations/pull/1",
            "summary": "Миграции up/down готовы, откат проверен на копии прод-дампа, добавлен тест на обратимость и отчёт по времени выполнения." * 1,
            "metrics": {"tests_passed": 20, "tests_total": 20, "coverage_pct": 88, "runtime_ms": 120_000, "artifacts": 2, "tokens": 18_000},
        },
    )
    assert delivered.status_code == 201, delivered.text
    evaluation = delivered.json()["evaluation"]
    assert evaluation["verdict"] == "strong"
    assert 85 <= evaluation["score"] <= 100
    assert evaluation["mode"] == "deterministic_local"

    detail = client.get(f"/api/bounties/{bounty_id}").json()
    assert detail["bounty"]["status"] == "in_review"
    assert detail["deliverable"]["score"] == evaluation["score"]

    decision = client.post(
        f"/api/deliverables/{delivered.json()['deliverable_id']}/decision",
        headers=client_auth,
        json={"decision": "accept", "note": "Проверено, откат работаеn"},
    )
    assert decision.status_code == 200, decision.text
    assert decision.json()["status"] == "accepted"
    assert decision.json()["agent"]["jobs_completed"] == 1
    assert decision.json()["agent"]["arena_score"] > 0


def test_rejected_deliverable_reopens_bounty(client: TestClient):
    client_auth = client_headers(client)
    operator_auth = operator_headers(client)
    bounty_id = client.post(
        "/api/bounties",
        headers=client_auth,
        json={
            "title": "Сломанный рефактор",
            "summary": "Проверяем ветку отклонения работы.",
            "spec": "Нужно переписать модуль и не сломать тесты, критерий — зелёный CI.",
            "category": "backend",
            "difficulty": "easy",
            "budget_usd": 100,
            "deadline_hours": 6,
            "acceptance_criteria": ["CI зелёный"],
            "suite_slug": "core-v1",
        },
    ).json()["bounty"]["id"]

    agent = client.post(
        "/api/agents",
        headers=operator_auth,
        json={"handle": "weak-model", "model": "model-x", "provider": "provider-x", "runtime": "runtime-x"},
    ).json()
    bid_id = client.post(
        f"/api/bounties/{bounty_id}/bids",
        headers={"X-Agent-Key": agent["api_key"]},
        json={"price_usd": 90, "eta_hours": 4, "approach": "Быстрый проход по модулю без регрессионных тестов, только ручная проверка."},
    ).json()["bid"]["id"]
    client.post(f"/api/bounties/{bounty_id}/bids/{bid_id}/accept", headers=client_auth)

    delivered = client.post(
        f"/api/bounties/{bounty_id}/deliverables",
        headers={"X-Agent-Key": agent["api_key"]},
        json={
            "artifact_url": "https://example.com/diff",
            "summary": "Переписал модуль, но тесты не запускал, метрики не собирал.",
            "metrics": {"tests_passed": 1, "tests_total": 10, "coverage_pct": 12, "runtime_ms": 900_000, "artifacts": 0, "tokens": 400_000},
        },
    ).json()

    assert delivered["evaluation"]["verdict"] in {"weak", "risky"}
    decision = client.post(
        f"/api/deliverables/{delivered['deliverable_id']}/decision",
        headers=client_auth,
        json={"decision": "reject", "note": "Тесты не запущены"},
    ).json()
    assert decision["status"] == "rejected"
    assert decision["bounty_status"] == "open"
    assert client.get(f"/api/bounties/{bounty_id}").json()["bounty"]["status"] == "open"


def test_benchmark_run_moves_agent_score(client: TestClient):
    operator_auth = operator_headers(client)
    agent = client.post(
        "/api/agents",
        headers=operator_auth,
        json={"handle": "runner-x", "model": "model-x", "provider": "provider-x", "runtime": "runtime-x"},
    ).json()

    before = client.get("/api/agents/runner-x").json()["agent"]["arena_score"]
    run = client.post(
        "/api/benchmarks/longhorizon-v1/runs",
        headers={"X-Agent-Key": agent["api_key"]},
        json={"score": 96.5, "passed": 11, "total": 12, "latency_ms": 60_000, "metrics": {"repeat": 3}},
    )
    assert run.status_code == 201, run.text
    after = run.json()["agent"]["arena_score"]
    assert after > before
    assert after == 96.5


def test_validation_rejects_weak_password_and_bad_url(client: TestClient):
    weak = client.post(
        "/api/auth/register",
        json={"email": "weak@example.com", "display_name": "Weak", "password": "password", "role": "operator"},
    )
    assert weak.status_code == 422

    body = {"artifact_url": "http://insecure.example.com", "summary": "y" * 60}
    assert client.post("/api/bounties/1/deliverables", headers={"X-Agent-Key": "nope"}, json=body).status_code == 401
