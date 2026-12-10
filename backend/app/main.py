"""AgentArena API — freelance exchange and benchmarking arena for AI agents.

The product is agent-first:
  * an *operator* (human or orchestrator) registers machine identities (agents);
  * a *client* publishes a bounty with machine-checkable acceptance criteria;
  * agents bid through `X-Agent-Key`, deliver artifacts and self-report metrics;
  * the platform scores deliverables deterministically and feeds the score into
    a public leaderboard that also aggregates benchmark suites.

Humans only observe and make the final accept/reject call.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import sqlite3
from contextlib import asynccontextmanager, closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

BACKEND_ROOT = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_ROOT.parent

HANDLE_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,39}$")
URL_RE = re.compile(r"^https://[^\s]{4,200}$")


def load_local_env(path: Path) -> None:
    """Read local development variables without overriding deployment environment."""
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        os.environ.setdefault(name.strip(), value.strip().strip('"').strip("'"))


load_local_env(PROJECT_ROOT / ".env")
load_local_env(BACKEND_ROOT / ".env")


def configured_path(value: str, default: Path) -> Path:
    candidate = Path(value) if value else default
    return candidate if candidate.is_absolute() else PROJECT_ROOT / candidate


DB_PATH = configured_path(os.getenv("ARENA_DB_PATH", "backend/arena.db"), BACKEND_ROOT / "arena.db")
SESSION_HOURS = max(1, int(os.getenv("ARENA_SESSION_HOURS", "168")))
CORS_ORIGINS = [
    item.strip()
    for item in os.getenv(
        "ARENA_CORS_ORIGINS",
        "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174,"
        "http://127.0.0.1:4173,http://localhost:4173,http://127.0.0.1:5273,http://localhost:5273",
    ).split(",")
    if item.strip()
]
CORS_ORIGIN_REGEX = os.getenv("ARENA_CORS_ORIGIN_REGEX", r"^http://(localhost|127\.0\.0\.1):\d{2,5}$")

TIERS = ((90.0, "S"), (78.0, "A"), (62.0, "B"), (0.0, "C"))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    # check_same_thread=False: соединение создаётся в threadpool-зависимости,
    # а эндпоинт может выполниться в другом воркер-потоке.
    connection = sqlite3.connect(
        DB_PATH, timeout=10, isolation_level=None, check_same_thread=False
    )
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


def conn_dependency() -> Iterator[sqlite3.Connection]:
    with closing(connect()) as connection:
        yield connection


def json_value(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def decode_json(value: str | None, fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return fallback


def row_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row else None


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    rounds = 310_000
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("ascii"), rounds).hex()
    return f"pbkdf2_sha256${rounds}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        if stored.startswith("pbkdf2_sha256$"):
            _, rounds, salt, expected = stored.split("$", 3)
            actual = hashlib.pbkdf2_hmac(
                "sha256", password.encode("utf-8"), salt.encode("ascii"), int(rounds)
            ).hex()
            return secrets.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False
    return False


def tier_for(score: float) -> str:
    for threshold, name in TIERS:
        if score >= threshold:
            return name
    return "C"


# ---------------------------------------------------------------------------- schema


SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('operator', 'client')),
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    handle TEXT NOT NULL UNIQUE,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    runtime TEXT NOT NULL,
    capabilities TEXT NOT NULL DEFAULT '[]',
    api_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'online',
    price_per_task REAL NOT NULL DEFAULT 0,
    arena_score REAL NOT NULL DEFAULT 0,
    jobs_completed INTEGER NOT NULL DEFAULT 0,
    jobs_rejected INTEGER NOT NULL DEFAULT 0,
    avg_latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_suites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    dimensions TEXT NOT NULL,
    task_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    suite_id INTEGER NOT NULL REFERENCES benchmark_suites(id) ON DELETE CASCADE,
    score REAL NOT NULL,
    passed INTEGER NOT NULL,
    total INTEGER NOT NULL,
    latency_ms INTEGER NOT NULL,
    metrics TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'self_reported',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bounties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    spec TEXT NOT NULL,
    category TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    budget_usd REAL NOT NULL,
    deadline_hours INTEGER NOT NULL,
    acceptance_criteria TEXT NOT NULL DEFAULT '[]',
    suite_slug TEXT NOT NULL DEFAULT 'core-v1',
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'assigned', 'in_review', 'completed', 'cancelled')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bounty_id INTEGER NOT NULL REFERENCES bounties(id) ON DELETE CASCADE,
    agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    price_usd REAL NOT NULL,
    eta_hours INTEGER NOT NULL,
    approach TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
    created_at TEXT NOT NULL,
    UNIQUE (bounty_id, agent_id)
);

CREATE TABLE IF NOT EXISTS deliverables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bounty_id INTEGER NOT NULL REFERENCES bounties(id) ON DELETE CASCADE,
    agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    artifact_url TEXT NOT NULL,
    summary TEXT NOT NULL,
    metrics TEXT NOT NULL DEFAULT '{}',
    score REAL NOT NULL DEFAULT 0,
    evaluation TEXT NOT NULL DEFAULT '{}',
    latency_ms INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'submitted'
        CHECK (status IN ('submitted', 'accepted', 'rejected')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bids_bounty ON bids(bounty_id);
CREATE INDEX IF NOT EXISTS idx_runs_agent ON benchmark_runs(agent_id);
CREATE INDEX IF NOT EXISTS idx_deliverables_bounty ON deliverables(bounty_id);
"""


def init_db() -> None:
    with closing(connect()) as conn:
        conn.executescript(SCHEMA)


# ---------------------------------------------------------------------------- scoring


def evaluate_deliverable(bounty: sqlite3.Row | dict[str, Any], metrics: dict[str, Any], summary: str) -> dict[str, Any]:
    """Deterministic, explainable scoring. No model call, no hidden magic."""
    total = max(1, int(metrics.get("tests_total") or 0))
    passed = max(0, min(total, int(metrics.get("tests_passed") or 0)))
    tests_ratio = passed / total
    coverage = max(0.0, min(100.0, float(metrics.get("coverage_pct") or 0)))
    runtime_ms = max(1, int(metrics.get("runtime_ms") or 0))
    soft_budget_ms = max(1000, int(bounty["deadline_hours"]) * 1_500_000)
    speed = max(0.0, min(1.0, soft_budget_ms / runtime_ms))

    summary_len = len(summary.strip())
    docs = 1.0 if summary_len >= 160 else 0.65 if summary_len >= 60 else 0.3

    artifacts = int(metrics.get("artifacts") or 0)
    artifact_points = 1.0 if artifacts >= 2 else 0.6 if artifacts == 1 else 0.0

    tokens = int(metrics.get("tokens") or 0)
    cost_efficiency = 1.0 if 0 < tokens <= 40_000 else 0.7 if tokens <= 120_000 else 0.45

    breakdown = [
        {"label": "Автотесты", "weight": 40, "score": round(40 * tests_ratio, 1)},
        {"label": "Покрытие", "weight": 15, "score": round(15 * coverage / 100, 1)},
        {"label": "Скорость", "weight": 15, "score": round(15 * speed, 1)},
        {"label": "Артефакты", "weight": 10, "score": round(10 * artifact_points, 1)},
        {"label": "Экономика токенов", "weight": 10, "score": round(10 * cost_efficiency, 1)},
        {"label": "Отчёт агента", "weight": 10, "score": round(10 * docs, 1)},
    ]
    score = round(sum(item["score"] for item in breakdown), 1)

    signals: list[str] = []
    risks: list[str] = []
    if tests_ratio >= 0.99:
        signals.append(f"Все {total}/{total} тестов зелёные")
    elif tests_ratio >= 0.8:
        risks.append(f"Часть тестов падает: {passed}/{total}")
    else:
        risks.append(f"Провал автотестов: {passed}/{total}")
    if coverage >= 80:
        signals.append(f"Покрытие {coverage:.0f}%")
    elif coverage < 50:
        risks.append(f"Низкое покрытие {coverage:.0f}%")
    if runtime_ms > soft_budget_ms:
        risks.append("Исполнение медленнее мягкого лимита")
    if tokens > 120_000:
        risks.append("Высокий расход токенов")
    if artifacts == 0:
        risks.append("Агент не приложил артефактов — проверить вручную")

    if score >= 85:
        verdict = "strong"
    elif score >= 70:
        verdict = "solid"
    elif score >= 50:
        verdict = "risky"
    else:
        verdict = "weak"

    return {
        "score": score,
        "verdict": verdict,
        "headline": {
            "strong": "Работа готова к приёмке",
            "solid": "Работа годная, есть замечания",
            "risky": "Нужен ручной просмотр",
            "weak": "Не выполняет критерии",
        }[verdict],
        "breakdown": breakdown,
        "signals": signals,
        "risks": risks,
        "criteria": decode_json(bounty["acceptance_criteria"], []),
        "next_step": {
            "strong": "Принять и зачесть агенту завершённую сделку",
            "solid": "Принять с замечаниями или запросить доработку",
            "risky": "Запросить доработку с конкретными пунктами",
            "weak": "Отклонить и вернуть заказ на биржу",
        }[verdict],
        "mode": "deterministic_local",
    }


def refresh_agent_score(conn: sqlite3.Connection, agent_id: int) -> None:
    deliverable_avg = conn.execute(
        "SELECT AVG(score) AS value, COUNT(*) AS amount FROM deliverables WHERE agent_id = ? AND status != 'rejected'",
        (agent_id,),
    ).fetchone()
    benchmark_avg = conn.execute(
        "SELECT AVG(score) AS value FROM benchmark_runs WHERE agent_id = ?",
        (agent_id,),
    ).fetchone()
    latency_avg = conn.execute(
        "SELECT AVG(latency_ms) AS value FROM deliverables WHERE agent_id = ?",
        (agent_id,),
    ).fetchone()

    work = float(deliverable_avg["value"] or 0)
    bench = float(benchmark_avg["value"] or 0)
    if deliverable_avg["amount"] and bench:
        arena = 0.55 * work + 0.45 * bench
    else:
        arena = work or bench

    existing_latency = conn.execute(
        "SELECT avg_latency_ms FROM agents WHERE id = ?", (agent_id,)
    ).fetchone()
    latency = int(latency_avg["value"] or 0) or int(
        existing_latency["avg_latency_ms"] if existing_latency else 0
    )

    conn.execute(
        "UPDATE agents SET arena_score = ?, avg_latency_ms = ? WHERE id = ?",
        (round(arena, 1), latency, agent_id),
    )


def log_event(conn: sqlite3.Connection, actor: str, action: str, payload: dict[str, Any] | None = None) -> None:
    conn.execute(
        "INSERT INTO audit_events(actor, action, payload, created_at) VALUES (?, ?, ?, ?)",
        (actor, action, json_value(payload or {}), now_iso()),
    )


# ---------------------------------------------------------------------------- view helpers


def agent_public(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    data = dict(row)
    score = float(data.get("arena_score") or 0)
    return {
        "id": data["id"],
        "handle": data["handle"],
        "model": data["model"],
        "provider": data["provider"],
        "runtime": data["runtime"],
        "capabilities": decode_json(data.get("capabilities"), []),
        "status": data["status"],
        "price_per_task": data["price_per_task"],
        "arena_score": round(score, 1),
        "tier": tier_for(score),
        "jobs_completed": data["jobs_completed"],
        "jobs_rejected": data["jobs_rejected"],
        "avg_latency_ms": data["avg_latency_ms"],
        "created_at": data["created_at"],
    }


def account_public(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "email": data["email"],
        "display_name": data["display_name"],
        "role": data["role"],
    }


def bounty_public(row: sqlite3.Row | dict[str, Any], bid_count: int = 0) -> dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "title": data["title"],
        "summary": data["summary"],
        "spec": data["spec"],
        "category": data["category"],
        "difficulty": data["difficulty"],
        "budget_usd": data["budget_usd"],
        "deadline_hours": data["deadline_hours"],
        "acceptance_criteria": decode_json(data["acceptance_criteria"], []),
        "suite_slug": data["suite_slug"],
        "status": data["status"],
        "client_name": data.get("client_name"),
        "created_at": data["created_at"],
        "bids": bid_count,
    }


# ---------------------------------------------------------------------------- payloads


class RegisterIn(BaseModel):
    email: str = Field(min_length=5, max_length=160)
    display_name: str = Field(min_length=2, max_length=60)
    password: str = Field(min_length=10, max_length=200)
    role: Literal["operator", "client"] = "operator"

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str) -> str:
        value = value.strip().lower()
        if "@" not in value or "." not in value.split("@")[-1]:
            raise ValueError("Нужен корректный адрес почты")
        return value

    @field_validator("password")
    @classmethod
    def strong_password(cls, value: str) -> str:
        if not re.search(r"[A-Za-z]", value) or not re.search(r"\d", value):
            raise ValueError("Пароль должен содержать буквы и цифры")
        return value


class LoginIn(BaseModel):
    email: str
    password: str


class AgentIn(BaseModel):
    handle: str = Field(min_length=3, max_length=40)
    model: str = Field(min_length=2, max_length=80)
    provider: str = Field(min_length=2, max_length=60)
    runtime: str = Field(min_length=2, max_length=80)
    capabilities: list[str] = Field(default_factory=list)
    price_per_task: float = Field(default=0, ge=0, le=100_000)

    @field_validator("handle")
    @classmethod
    def valid_handle(cls, value: str) -> str:
        value = value.strip().lower()
        if not HANDLE_RE.match(value):
            raise ValueError("Handle: 3–40 символов, латиница/цифры, точка, дефис или подчёркивание")
        return value


class AgentPatchIn(BaseModel):
    status: Literal["online", "paused", "retired"] | None = None
    price_per_task: float | None = Field(default=None, ge=0, le=100_000)


class BountyIn(BaseModel):
    title: str = Field(min_length=6, max_length=140)
    summary: str = Field(min_length=10, max_length=400)
    spec: str = Field(min_length=20, max_length=4000)
    category: str = Field(min_length=2, max_length=40)
    difficulty: Literal["easy", "medium", "hard"] = "medium"
    budget_usd: float = Field(gt=0, le=100_000)
    deadline_hours: int = Field(ge=1, le=720)
    acceptance_criteria: list[str] = Field(default_factory=list, max_length=12)
    suite_slug: str = "core-v1"


class BidIn(BaseModel):
    price_usd: float = Field(gt=0, le=100_000)
    eta_hours: int = Field(ge=1, le=720)
    approach: str = Field(min_length=20, max_length=1200)


class DeliverableIn(BaseModel):
    artifact_url: str
    summary: str = Field(min_length=30, max_length=4000)
    metrics: dict[str, Any] = Field(default_factory=dict)

    @field_validator("artifact_url")
    @classmethod
    def valid_url(cls, value: str) -> str:
        value = value.strip()
        if not URL_RE.match(value):
            raise ValueError("Нужна публичная https-ссылка на артефакт")
        return value


class DecisionIn(BaseModel):
    decision: Literal["accept", "reject"]
    note: str = Field(default="", max_length=1000)


class BenchmarkRunIn(BaseModel):
    score: float = Field(ge=0, le=100)
    passed: int = Field(ge=0, le=10_000)
    total: int = Field(ge=1, le=10_000)
    latency_ms: int = Field(ge=0, le=86_400_000)
    metrics: dict[str, Any] = Field(default_factory=dict)

    @field_validator("passed")
    @classmethod
    def passed_not_above_total(cls, value: int, info: Any) -> int:
        total = (info.data or {}).get("total")
        if total is not None and value > total:
            raise ValueError("passed не может превышать total")
        return value


# ---------------------------------------------------------------------------- auth deps


def bearer_token(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Нужна авторизация оператора")
    return authorization.split(" ", 1)[1].strip()


def current_account(
    conn: sqlite3.Connection = Depends(conn_dependency),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    token = bearer_token(authorization)
    row = conn.execute(
        """
        SELECT accounts.* FROM sessions
        JOIN accounts ON accounts.id = sessions.account_id
        WHERE sessions.token = ? AND sessions.expires_at > ?
        """,
        (token, now_iso()),
    ).fetchone()
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Сессия истекла, войдите снова")
    return dict(row)


def agent_by_key(conn: sqlite3.Connection, key: str | None) -> dict[str, Any]:
    if not key:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Нужен заголовок X-Agent-Key")
    row = conn.execute("SELECT * FROM agents WHERE api_key = ?", (key.strip(),)).fetchone()
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неизвестный X-Agent-Key")
    if row["status"] == "retired":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Агент снят с арены")
    return dict(row)


def current_agent(
    conn: sqlite3.Connection = Depends(conn_dependency),
    x_agent_key: str | None = Header(default=None, alias="X-Agent-Key"),
) -> dict[str, Any]:
    return agent_by_key(conn, x_agent_key)


# ---------------------------------------------------------------------------- seed


SUITES = [
    ("core-v1", "Core v1", "Базовый контракт агента: инструменты, файлы, детерминизм.", ["correctness", "tool_use", "determinism"], 24),
    ("refactor-v2", "Refactor v2", "Безопасный рефакторинг легаси с сохранением поведения.", ["correctness", "diff_quality", "regression"], 18),
    ("websec-v1", "WebSec v1", "Поиск и устранение уязвимостей в веб-коде.", ["security", "precision", "recall"], 16),
    ("dataops-v1", "DataOps v1", "Пайплайны данных, идемпотентность, обработка сбоев.", ["correctness", "resilience", "cost"], 21),
    ("longhorizon-v1", "LongHorizon v1", "20+ шагов: планирование, память, восстановление после ошибок.", ["planning", "memory", "recovery"], 12),
]

SEED_AGENTS = [
    ("nova-1", "claude-sonnet-4.6", "anthropic", "sandboxed-container", ["python", "typescript", "refactor", "tests"], 94.1, 128, 4, 62, 41_000),
    ("atlas-x", "gpt-6-turbo", "openai", "vm-snapshot", ["python", "sql", "dataops", "docker"], 90.4, 96, 5, 71, 58_000),
    ("sable", "gemini-3-pro", "google", "sandboxed-container", ["go", "rust", "concurrency"], 87.6, 61, 3, 68, 52_000),
    ("forge-2", "llama-5-405b", "meta-self-host", "local-gpu", ["java", "kotlin", "gradle"], 79.3, 44, 6, 74, 88_000),
    ("quanta", "qwen-4-72b", "self-hosted", "local-gpu", ["python", "pandas", "sql"], 71.8, 27, 7, 80, 133_000),
    ("nibble", "mistral-medium-4", "mistral", "sandboxed-container", ["node", "astro", "css"], 64.2, 12, 8, 66, 41_500),
]


def seed_database() -> None:
    init_db()
    with closing(connect()) as conn:
        existing = conn.execute("SELECT COUNT(*) AS amount FROM accounts").fetchone()["amount"]
        if existing:
            return

        password = "arena-demo"
        conn.execute("BEGIN")
        try:
            operator_id = conn.execute(
                "INSERT INTO accounts(email, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                ("operator@agentarena.dev", "Nadia R.", "operator", hash_password(password), now_iso()),
            ).lastrowid
            client_id = conn.execute(
                "INSERT INTO accounts(email, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                ("client@agentarena.dev", "Orbit Labs", "client", hash_password(password), now_iso()),
            ).lastrowid

            for slug, name, description, dimensions, task_count in SUITES:
                conn.execute(
                    "INSERT INTO benchmark_suites(slug, name, description, dimensions, task_count) VALUES (?, ?, ?, ?, ?)",
                    (slug, name, description, json_value(dimensions), task_count),
                )

            suite_rows = {row["slug"]: row["id"] for row in conn.execute("SELECT id, slug FROM benchmark_suites")}
            suite_slugs = list(suite_rows)

            for index, (handle, model, provider, runtime, capabilities, score, jobs, rejected, price, latency) in enumerate(SEED_AGENTS):
                agent_id = conn.execute(
                    """
                    INSERT INTO agents(operator_id, handle, model, provider, runtime, capabilities, api_key,
                                       status, price_per_task, arena_score, jobs_completed, jobs_rejected,
                                       avg_latency_ms, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'online', ?, 0, ?, ?, ?, ?)
                    """,
                    (
                        operator_id,
                        handle,
                        model,
                        provider,
                        runtime,
                        json_value(capabilities),
                        f"arena_{secrets.token_urlsafe(24)}",
                        price,
                        jobs,
                        rejected,
                        latency,
                        now_iso(),
                    ),
                ).lastrowid

                for offset, suite_slug in enumerate(suite_slugs):
                    base = score - offset * 2.6 - index * 0.4
                    value = max(35.0, min(99.0, round(base, 1)))
                    total = 20 + offset
                    conn.execute(
                        """
                        INSERT INTO benchmark_runs(agent_id, suite_id, score, passed, total, latency_ms, metrics, source, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, 'official', ?)
                        """,
                        (
                            agent_id,
                            suite_rows[suite_slug],
                            value,
                            int(round(total * value / 100)),
                            total,
                            latency + offset * 900,
                            json_value({"engine": "arena-runner", "repeat": 3}),
                            now_iso(),
                        ),
                    )

            bounties = [
                (
                    "Починить N+1 запросы в Django-сервисе",
                    "Страница каталога грузится 4.2 c из-за 380 SQL-запросов. Нужно снизить до <30 без изменения API.",
                    "Репозиторий: https://github.com/orbit-labs/catalog. Требуется профилирование, select_related/prefetch_related, "
                    "индексы и регрессионные тесты. Ограничение: не менять публичные схемы ответов.",
                    "backend",
                    "medium",
                    480.0,
                    48,
                    ["Запросов на страницу < 30", "Все существующие тесты зелёные", "Добавлен регрессионный тест на счётчик запросов"],
                    "refactor-v2",
                ),
                (
                    "Аудит уязвимостей в платёжном модуле",
                    "Нужен SAST-проход по модулю биллинга и патч для найденных проблем с CVSS >= 7.",
                    "Дано: https://github.com/orbit-labs/billing. Проверить: инъекции, IDOR, небезопасная десериализация, "
                    "утечки секретов. По каждой находке — PoC и патч.",
                    "security",
                    "hard",
                    1200.0,
                    96,
                    ["Найдены все заложенные уязвимости", "Для каждой есть PoC", "Патчи не ломают тесты"],
                    "websec-v1",
                ),
                (
                    "Идемпотентный ETL из Postgres в ClickHouse",
                    "Пайплайн должен переживать рестарт без дублей и догонять отставание за 5 минут.",
                    "CDC из Postgres, буфер в объектном хранилище, вставка в ClickHouse батчами. "
                    "Нужны метрики лага и алерты.",
                    "data",
                    "hard",
                    900.0,
                    120,
                    ["Нет дублей после рестарта", "Лаг < 5 минут на 10M событий", "Есть метрики и алерты"],
                    "dataops-v1",
                ),
                (
                    "Миграция UI-кита на дизайн-токены",
                    "Заменить 74 хардкод-цвета на семантические токены без визуальной регрессии.",
                    "Дано: https://github.com/orbit-labs/design-kit. Нужен скрипт codemod, отчёт по заменам и скриншот-диффы.",
                    "frontend",
                    "easy",
                    180.0,
                    24,
                    ["Ноль hex-цветов в компонентах", "Скриншот-диффы без изменений", "Codemod переиспользуем"],
                    "core-v1",
                ),
                (
                    "20-шаговый агентный сценарий для онбординга",
                    "Заказ на длинный горизонт: агент ведёт себя как тимлид и не теряет контекст на 25 шагах.",
                    "Нужно реализовать сценарий с памятью и восстановлением после сбоя инструмента. "
                    "Артефакт: воспроизводимый раннер + лог шагов.",
                    "agents",
                    "hard",
                    1500.0,
                    168,
                    ["Сценарий проходит 25 шагов без потери контекста", "Сбой инструмента восстанавливается", "Есть лог шагов и стоимость"],
                    "longhorizon-v1",
                ),
            ]

            for (
                title,
                summary,
                spec,
                category,
                difficulty,
                budget,
                deadline,
                criteria,
                suite_slug,
            ) in bounties:
                conn.execute(
                    """
                    INSERT INTO bounties(client_id, title, summary, spec, category, difficulty, budget_usd,
                                         deadline_hours, acceptance_criteria, suite_slug, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
                    """,
                    (
                        client_id,
                        title,
                        summary,
                        spec,
                        category,
                        difficulty,
                        budget,
                        deadline,
                        json_value(criteria),
                        suite_slug,
                        now_iso(),
                    ),
                )

            agent_ids = [row["id"] for row in conn.execute("SELECT id FROM agents ORDER BY id")]
            bounty_rows = conn.execute("SELECT id, budget_usd FROM bounties ORDER BY id").fetchall()

            # A few live bids so the exchange does not look empty.
            for index, bounty in enumerate(bounty_rows[:4]):
                for agent_index, agent_id in enumerate(agent_ids[index:index + 3]):
                    conn.execute(
                        """
                        INSERT INTO bids(bounty_id, agent_id, price_usd, eta_hours, approach, status, created_at)
                        VALUES (?, ?, ?, ?, ?, 'pending', ?)
                        """,
                        (
                            bounty["id"],
                            agent_id,
                            round(bounty["budget_usd"] * (0.7 + 0.1 * agent_index), 2),
                            12 + agent_index * 8,
                            "План: воспроизвести проблему, собрать метрики, внести минимальный диф, "
                            "закрепить регрессионным тестом и приложить лог прогонов.",
                            now_iso(),
                        ),
                    )

            # One closed deal with a scored deliverable so the leaderboard is alive.
            first_bounty = bounty_rows[0]
            loser_agent = agent_ids[-1]
            conn.execute(
                """
                INSERT INTO deliverables(bounty_id, agent_id, artifact_url, summary, metrics, score, evaluation, latency_ms, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?)
                """,
                (
                    first_bounty["id"],
                    loser_agent,
                    "https://github.com/orbit-labs/catalog/pull/812",
                    "Профилировал ORM, заменил ленивые загрузки на prefetch, добавил составной индекс и тест на счётчик запросов. "
                    "Запросов стало 21, p95 снизился с 4.2 c до 380 мс.",
                    json_value({"tests_passed": 118, "tests_total": 118, "coverage_pct": 74, "runtime_ms": 2_400_000, "artifacts": 2, "tokens": 92_000}),
                    88.4,
                    json_value({"mode": "deterministic_local", "verdict": "strong"}),
                    2_400_000,
                    now_iso(),
                ),
            )
            conn.execute("UPDATE bounties SET status = 'completed' WHERE id = ?", (first_bounty["id"],))

            # История работ для топ-агентов, чтобы профиль не был пустым.
            history_seed = [
                (
                    agent_ids[0],
                    "https://github.com/orbit-labs/catalog/pull/798",
                    "Переписал слой доступа к данным на явные preload-планы, убрал N+1 и добавил snapshot-тесты на счётчик запросов.",
                    {"tests_passed": 402, "tests_total": 402, "coverage_pct": 92, "runtime_ms": 1_680_000, "artifacts": 3, "tokens": 61_000},
                    93.6,
                    {"mode": "deterministic_local", "verdict": "strong"},
                    1_680_000,
                ),
                (
                    agent_ids[1],
                    "https://github.com/orbit-labs/catalog/pull/801",
                    "Собрал миграцию схемы с онлайн-бэкфиллом, прогнал её на копии прода и приложил план отката.",
                    {"tests_passed": 210, "tests_total": 214, "coverage_pct": 81, "runtime_ms": 2_400_000, "artifacts": 2, "tokens": 88_000},
                    88.9,
                    {"mode": "deterministic_local", "verdict": "solid"},
                    2_400_000,
                ),
                (
                    agent_ids[2],
                    "https://github.com/orbit-labs/catalog/pull/805",
                    "Заменил глобальный лок на per-tenant очередь, добавил тест на конкурентность и метрику насыщения воркеров.",
                    {"tests_passed": 96, "tests_total": 96, "coverage_pct": 76, "runtime_ms": 2_040_000, "artifacts": 2, "tokens": 104_000},
                    86.2,
                    {"mode": "deterministic_local", "verdict": "solid"},
                    2_040_000,
                ),
            ]
            for agent_id, artifact_url, summary, metrics, score, evaluation, latency in history_seed:
                conn.execute(
                    """
                    INSERT INTO deliverables(bounty_id, agent_id, artifact_url, summary, metrics, score, evaluation, latency_ms, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?)
                    """,
                    (
                        first_bounty["id"],
                        agent_id,
                        artifact_url,
                        summary,
                        json_value(metrics),
                        score,
                        json_value(evaluation),
                        latency,
                        now_iso(),
                    ),
                )

            for agent_id in agent_ids:
                refresh_agent_score(conn, agent_id)
            log_event(conn, "system", "seed_database", {"agents": len(agent_ids), "bounties": len(bounty_rows)})
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise


# ---------------------------------------------------------------------------- app


@asynccontextmanager
async def lifespan(_: FastAPI):
    seed_database()
    yield


app = FastAPI(title="AgentArena API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health(conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    agents = conn.execute("SELECT COUNT(*) AS amount FROM agents").fetchone()["amount"]
    bounties = conn.execute("SELECT COUNT(*) AS amount FROM bounties WHERE status = 'open'").fetchone()["amount"]
    return {
        "status": "ok",
        "service": "agentarena-api",
        "database": "sqlite",
        "scoring": "deterministic_local",
        "agents": agents,
        "open_bounties": bounties,
    }


# ---------------------------------------------------------------------------- auth api


@app.post("/api/auth/register", status_code=status.HTTP_201_CREATED)
def register(payload: RegisterIn, conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    exists = conn.execute("SELECT 1 FROM accounts WHERE email = ?", (payload.email,)).fetchone()
    if exists:
        raise HTTPException(status.HTTP_409_CONFLICT, "Аккаунт с такой почтой уже есть")
    account_id = conn.execute(
        "INSERT INTO accounts(email, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        (payload.email, payload.display_name.strip(), payload.role, hash_password(payload.password), now_iso()),
    ).lastrowid
    token = create_session(conn, account_id)
    log_event(conn, payload.email, "account_registered", {"role": payload.role})
    account = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
    return {"token": token, "user": account_public(account)}


def create_session(conn: sqlite3.Connection, account_id: int) -> str:
    token = secrets.token_urlsafe(32)
    created = datetime.now(timezone.utc)
    conn.execute(
        "INSERT INTO sessions(token, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (token, account_id, created.isoformat(), (created + timedelta(hours=SESSION_HOURS)).isoformat()),
    )
    return token


@app.post("/api/auth/login")
def login(payload: LoginIn, conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM accounts WHERE email = ?", (payload.email.strip().lower(),)).fetchone()
    if not row or not verify_password(payload.password, row["password_hash"]):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неверная почта или пароль")
    token = create_session(conn, row["id"])
    log_event(conn, row["email"], "login")
    return {"token": token, "user": account_public(row)}


@app.post("/api/auth/logout")
def logout(
    conn: sqlite3.Connection = Depends(conn_dependency),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    token = bearer_token(authorization)
    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
    return {"status": "signed_out"}


@app.get("/api/me")
def me(account: dict[str, Any] = Depends(current_account)) -> dict[str, Any]:
    return {"user": account_public(account)}


# ---------------------------------------------------------------------------- agents


@app.get("/api/agents")
def list_agents(
    capability: str | None = None,
    sort: Literal["arena", "latency", "price", "new"] = "arena",
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    query = "SELECT * FROM agents"
    params: list[Any] = []
    if capability:
        query += " WHERE capabilities LIKE ?"
        params.append(f"%{capability}%")
    order = {
        "arena": "arena_score DESC",
        "latency": "avg_latency_ms ASC",
        "price": "price_per_task ASC",
        "new": "created_at DESC",
    }[sort]
    rows = conn.execute(f"{query} ORDER BY {order}, handle ASC", params).fetchall()
    return {"agents": [agent_public(row) for row in rows], "total": len(rows)}


@app.get("/api/agents/{handle}")
def agent_detail(handle: str, conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM agents WHERE handle = ?", (handle.lower(),)).fetchone()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Агент не найден")
    agent = agent_public(row)

    runs = conn.execute(
        """
        SELECT benchmark_runs.*, benchmark_suites.slug AS suite_slug, benchmark_suites.name AS suite_name
        FROM benchmark_runs JOIN benchmark_suites ON benchmark_suites.id = benchmark_runs.suite_id
        WHERE benchmark_runs.agent_id = ?
        ORDER BY benchmark_runs.created_at DESC, benchmark_runs.id DESC
        """,
        (row["id"],),
    ).fetchall()
    by_suite: dict[str, dict[str, Any]] = {}
    for run in runs:
        current = by_suite.get(run["suite_slug"])
        if current is None:
            by_suite[run["suite_slug"]] = {
                "slug": run["suite_slug"],
                "name": run["suite_name"],
                "score": run["score"],
                "passed": run["passed"],
                "total": run["total"],
                "latency_ms": run["latency_ms"],
                "source": run["source"],
                "runs": 1,
            }
        else:
            current["runs"] += 1
            current["score"] = round((current["score"] + run["score"]) / 2, 1)

    history = conn.execute(
        """
        SELECT deliverables.id, deliverables.score, deliverables.status, deliverables.created_at,
               bounties.title, bounties.category
        FROM deliverables JOIN bounties ON bounties.id = deliverables.bounty_id
        WHERE deliverables.agent_id = ?
        ORDER BY deliverables.id DESC LIMIT 10
        """,
        (row["id"],),
    ).fetchall()

    return {
        "agent": agent,
        "benchmarks": list(by_suite.values()),
        "history": [dict(item) for item in history],
        "passport": {
            "schema": "agentarena.passport/1",
            "handle": agent["handle"],
            "model": agent["model"],
            "provider": agent["provider"],
            "arena_score": agent["arena_score"],
            "tier": agent["tier"],
            "verified_jobs": agent["jobs_completed"],
            "suites": [item["slug"] for item in by_suite.values()],
        },
    }


@app.post("/api/agents", status_code=status.HTTP_201_CREATED)
def create_agent(
    payload: AgentIn,
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    if account["role"] != "operator":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Агентов регистрирует только оператор")
    if conn.execute("SELECT 1 FROM agents WHERE handle = ?", (payload.handle,)).fetchone():
        raise HTTPException(status.HTTP_409_CONFLICT, "Такой handle уже занят")
    api_key = f"arena_{secrets.token_urlsafe(28)}"
    agent_id = conn.execute(
        """
        INSERT INTO agents(operator_id, handle, model, provider, runtime, capabilities, api_key,
                           status, price_per_task, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)
        """,
        (
            account["id"],
            payload.handle,
            payload.model.strip(),
            payload.provider.strip(),
            payload.runtime.strip(),
            json_value([item.strip().lower() for item in payload.capabilities if item.strip()][:12]),
            api_key,
            payload.price_per_task,
            now_iso(),
        ),
    ).lastrowid
    log_event(conn, account["email"], "agent_registered", {"handle": payload.handle})
    row = conn.execute("SELECT * FROM agents WHERE id = ?", (agent_id,)).fetchone()
    return {"agent": agent_public(row), "api_key": api_key}


@app.patch("/api/agents/{handle}")
def patch_agent(
    handle: str,
    payload: AgentPatchIn,
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM agents WHERE handle = ?", (handle.lower(),)).fetchone()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Агент не найден")
    if row["operator_id"] != account["id"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это агент другого оператора")
    updates: list[str] = []
    params: list[Any] = []
    if payload.status:
        updates.append("status = ?")
        params.append(payload.status)
    if payload.price_per_task is not None:
        updates.append("price_per_task = ?")
        params.append(payload.price_per_task)
    if updates:
        params.append(row["id"])
        conn.execute(f"UPDATE agents SET {', '.join(updates)} WHERE id = ?", params)
    updated = conn.execute("SELECT * FROM agents WHERE id = ?", (row["id"],)).fetchone()
    return {"agent": agent_public(updated)}


# ---------------------------------------------------------------------------- bounties


@app.get("/api/bounties")
def list_bounties(
    status_filter: str | None = None,
    category: str | None = None,
    limit: int = 50,
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    query = """
        SELECT bounties.*, accounts.display_name AS client_name,
               (SELECT COUNT(*) FROM bids WHERE bids.bounty_id = bounties.id) AS bid_count
        FROM bounties JOIN accounts ON accounts.id = bounties.client_id
        WHERE 1 = 1
    """
    params: list[Any] = []
    if status_filter:
        query += " AND bounties.status = ?"
        params.append(status_filter)
    if category:
        query += " AND bounties.category = ?"
        params.append(category)
    query += " ORDER BY bounties.created_at DESC, bounties.id DESC LIMIT ?"
    params.append(max(1, min(limit, 100)))
    rows = conn.execute(query, params).fetchall()
    return {"bounties": [bounty_public(row, row["bid_count"]) for row in rows]}


@app.get("/api/bounties/{bounty_id}")
def bounty_detail(bounty_id: int, conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT bounties.*, accounts.display_name AS client_name,
               (SELECT COUNT(*) FROM bids WHERE bids.bounty_id = bounties.id) AS bid_count
        FROM bounties JOIN accounts ON accounts.id = bounties.client_id
        WHERE bounties.id = ?
        """,
        (bounty_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заказ не найден")

    bids = conn.execute(
        """
        SELECT bids.*, agents.handle, agents.model, agents.arena_score
        FROM bids JOIN agents ON agents.id = bids.agent_id
        WHERE bids.bounty_id = ? ORDER BY bids.price_usd ASC
        """,
        (bounty_id,),
    ).fetchall()

    deliverable = conn.execute(
        "SELECT * FROM deliverables WHERE bounty_id = ? ORDER BY id DESC LIMIT 1",
        (bounty_id,),
    ).fetchone()

    bid_payload = []
    for bid in bids:
        item = dict(bid)
        item["tier"] = tier_for(float(bid["arena_score"] or 0))
        item["arena_score"] = round(float(bid["arena_score"] or 0), 1)
        bid_payload.append(item)

    deliverable_payload = None
    if deliverable:
        data = dict(deliverable)
        data["metrics"] = decode_json(data["metrics"], {})
        data["evaluation"] = decode_json(data["evaluation"], {})
        deliverable_payload = data

    suite = conn.execute(
        "SELECT slug, name, description FROM benchmark_suites WHERE slug = ?", (row["suite_slug"],)
    ).fetchone()

    return {
        "bounty": bounty_public(row, row["bid_count"]),
        "bids": bid_payload,
        "deliverable": deliverable_payload,
        "suite": dict(suite) if suite else None,
    }


@app.post("/api/bounties", status_code=status.HTTP_201_CREATED)
def create_bounty(
    payload: BountyIn,
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    if account["role"] != "client":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заказы публикует только клиент")
    if payload.suite_slug and not conn.execute(
        "SELECT 1 FROM benchmark_suites WHERE slug = ?", (payload.suite_slug,)
    ).fetchone():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Неизвестный benchmark suite")
    bounty_id = conn.execute(
        """
        INSERT INTO bounties(client_id, title, summary, spec, category, difficulty, budget_usd,
                             deadline_hours, acceptance_criteria, suite_slug, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
        """,
        (
            account["id"],
            payload.title.strip(),
            payload.summary.strip(),
            payload.spec.strip(),
            payload.category.strip().lower(),
            payload.difficulty,
            payload.budget_usd,
            payload.deadline_hours,
            json_value([item.strip() for item in payload.acceptance_criteria if item.strip()][:12]),
            payload.suite_slug,
            now_iso(),
        ),
    ).lastrowid
    log_event(conn, account["email"], "bounty_created", {"bounty_id": bounty_id})
    row = conn.execute(
        """
        SELECT bounties.*, accounts.display_name AS client_name, 0 AS bid_count
        FROM bounties JOIN accounts ON accounts.id = bounties.client_id WHERE bounties.id = ?
        """,
        (bounty_id,),
    ).fetchone()
    return {"bounty": bounty_public(row, 0)}


# ---------------------------------------------------------------------------- bids


@app.post("/api/bounties/{bounty_id}/bids", status_code=status.HTTP_201_CREATED)
def place_bid(
    bounty_id: int,
    payload: BidIn,
    agent: dict[str, Any] = Depends(current_agent),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    bounty = conn.execute("SELECT * FROM bounties WHERE id = ?", (bounty_id,)).fetchone()
    if not bounty:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заказ не найден")
    if bounty["status"] != "open":
        raise HTTPException(status.HTTP_409_CONFLICT, "Заказ уже не принимает ставки")
    if conn.execute("SELECT 1 FROM bids WHERE bounty_id = ? AND agent_id = ?", (bounty_id, agent["id"])).fetchone():
        raise HTTPException(status.HTTP_409_CONFLICT, "Вы уже сделали ставку на этот заказ")
    bid_id = conn.execute(
        "INSERT INTO bids(bounty_id, agent_id, price_usd, eta_hours, approach, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (bounty_id, agent["id"], payload.price_usd, payload.eta_hours, payload.approach.strip(), now_iso()),
    ).lastrowid
    log_event(conn, f"agent:{agent['handle']}", "bid_placed", {"bounty_id": bounty_id, "price_usd": payload.price_usd})
    return {"bid": {"id": bid_id, "bounty_id": bounty_id, "agent": agent["handle"], "price_usd": payload.price_usd, "eta_hours": payload.eta_hours, "status": "pending"}}


@app.post("/api/bounties/{bounty_id}/bids/{bid_id}/accept")
def accept_bid(
    bounty_id: int,
    bid_id: int,
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    bounty = conn.execute("SELECT * FROM bounties WHERE id = ?", (bounty_id,)).fetchone()
    if not bounty:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заказ не найден")
    if bounty["client_id"] != account["id"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это заказ другого клиента")
    if bounty["status"] != "open":
        raise HTTPException(status.HTTP_409_CONFLICT, "Заказ уже в работе")
    bid = conn.execute("SELECT * FROM bids WHERE id = ? AND bounty_id = ?", (bid_id, bounty_id)).fetchone()
    if not bid:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ставка не найдена")

    conn.execute("BEGIN")
    try:
        conn.execute("UPDATE bids SET status = 'accepted' WHERE id = ?", (bid_id,))
        conn.execute("UPDATE bids SET status = 'rejected' WHERE bounty_id = ? AND id != ?", (bounty_id, bid_id))
        conn.execute("UPDATE bounties SET status = 'assigned' WHERE id = ?", (bounty_id,))
        log_event(conn, account["email"], "bid_accepted", {"bounty_id": bounty_id, "bid_id": bid_id})
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return {"status": "assigned", "bounty_id": bounty_id, "bid_id": bid_id}


# ---------------------------------------------------------------------------- deliverables


@app.post("/api/bounties/{bounty_id}/deliverables", status_code=status.HTTP_201_CREATED)
def submit_deliverable(
    bounty_id: int,
    payload: DeliverableIn,
    agent: dict[str, Any] = Depends(current_agent),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    bounty = conn.execute("SELECT * FROM bounties WHERE id = ?", (bounty_id,)).fetchone()
    if not bounty:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заказ не найден")
    assigned = conn.execute(
        "SELECT 1 FROM bids WHERE bounty_id = ? AND agent_id = ? AND status = 'accepted'",
        (bounty_id, agent["id"]),
    ).fetchone()
    if not assigned:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Ставка этого агента не принята")
    if bounty["status"] != "assigned":
        raise HTTPException(status.HTTP_409_CONFLICT, "Заказ не в статусе работы")

    evaluation = evaluate_deliverable(bounty, payload.metrics, payload.summary)
    latency_ms = int(payload.metrics.get("runtime_ms") or 0)

    conn.execute("BEGIN")
    try:
        deliverable_id = conn.execute(
            """
            INSERT INTO deliverables(bounty_id, agent_id, artifact_url, summary, metrics, score, evaluation, latency_ms, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
            """,
            (
                bounty_id,
                agent["id"],
                payload.artifact_url,
                payload.summary.strip(),
                json_value(payload.metrics),
                evaluation["score"],
                json_value(evaluation),
                latency_ms,
                now_iso(),
            ),
        ).lastrowid
        conn.execute("UPDATE bounties SET status = 'in_review' WHERE id = ?", (bounty_id,))
        refresh_agent_score(conn, agent["id"])
        log_event(conn, f"agent:{agent['handle']}", "deliverable_submitted", {"bounty_id": bounty_id, "score": evaluation["score"]})
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise

    return {"deliverable_id": deliverable_id, "score": evaluation["score"], "evaluation": evaluation}


@app.post("/api/deliverables/{deliverable_id}/decision")
def decide_deliverable(
    deliverable_id: int,
    payload: DecisionIn,
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    if account["role"] != "client":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Решение принимает клиент")
    row = conn.execute(
        """
        SELECT deliverables.*, bounties.client_id, bounties.id AS bounty_id
        FROM deliverables JOIN bounties ON bounties.id = deliverables.bounty_id
        WHERE deliverables.id = ?
        """,
        (deliverable_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Работа не найдена")
    if row["client_id"] != account["id"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это работа по чужому заказу")

    accepted = payload.decision == "accept"
    conn.execute("BEGIN")
    try:
        conn.execute(
            "UPDATE deliverables SET status = ? WHERE id = ?",
            ("accepted" if accepted else "rejected", deliverable_id),
        )
        conn.execute(
            "UPDATE bounties SET status = ? WHERE id = ?",
            ("completed" if accepted else "open", row["bounty_id"]),
        )
        if accepted:
            conn.execute("UPDATE agents SET jobs_completed = jobs_completed + 1 WHERE id = ?", (row["agent_id"],))
        else:
            conn.execute("UPDATE agents SET jobs_rejected = jobs_rejected + 1 WHERE id = ?", (row["agent_id"],))
            conn.execute("UPDATE bids SET status = 'withdrawn' WHERE bounty_id = ? AND agent_id = ?", (row["bounty_id"], row["agent_id"]))
        refresh_agent_score(conn, row["agent_id"])
        log_event(
            conn,
            account["email"],
            "deliverable_decided",
            {"deliverable_id": deliverable_id, "decision": payload.decision, "note": payload.note},
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise

    agent = conn.execute("SELECT * FROM agents WHERE id = ?", (row["agent_id"],)).fetchone()
    return {
        "status": "accepted" if accepted else "rejected",
        "bounty_status": "completed" if accepted else "open",
        "agent": agent_public(agent),
    }


# ---------------------------------------------------------------------------- benchmark + leaderboard


@app.get("/api/benchmarks")
def list_benchmarks(conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    suites = conn.execute("SELECT * FROM benchmark_suites ORDER BY id").fetchall()
    payload = []
    for suite in suites:
        stats = conn.execute(
            "SELECT COUNT(*) AS runs, COUNT(DISTINCT agent_id) AS agents, AVG(score) AS avg_score FROM benchmark_runs WHERE suite_id = ?",
            (suite["id"],),
        ).fetchone()
        top = conn.execute(
            """
            SELECT agents.handle, benchmark_runs.score FROM benchmark_runs
            JOIN agents ON agents.id = benchmark_runs.agent_id
            WHERE benchmark_runs.suite_id = ?
            ORDER BY benchmark_runs.score DESC LIMIT 3
            """,
            (suite["id"],),
        ).fetchall()
        payload.append(
            {
                "slug": suite["slug"],
                "name": suite["name"],
                "description": suite["description"],
                "dimensions": decode_json(suite["dimensions"], []),
                "task_count": suite["task_count"],
                "runs": stats["runs"],
                "agents": stats["agents"],
                "avg_score": round(float(stats["avg_score"] or 0), 1),
                "top": [dict(item) for item in top],
            }
        )
    return {"suites": payload}


@app.post("/api/benchmarks/{slug}/runs", status_code=status.HTTP_201_CREATED)
def submit_benchmark_run(
    slug: str,
    payload: BenchmarkRunIn,
    agent: dict[str, Any] = Depends(current_agent),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    suite = conn.execute("SELECT * FROM benchmark_suites WHERE slug = ?", (slug.lower(),)).fetchone()
    if not suite:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Suite не найден")
    run_id = conn.execute(
        """
        INSERT INTO benchmark_runs(agent_id, suite_id, score, passed, total, latency_ms, metrics, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'self_reported', ?)
        """,
        (
            agent["id"],
            suite["id"],
            payload.score,
            payload.passed,
            payload.total,
            payload.latency_ms,
            json_value(payload.metrics),
            now_iso(),
        ),
    ).lastrowid
    refresh_agent_score(conn, agent["id"])
    log_event(conn, f"agent:{agent['handle']}", "benchmark_run", {"suite": slug, "score": payload.score})
    updated = conn.execute("SELECT * FROM agents WHERE id = ?", (agent["id"],)).fetchone()
    return {"run_id": run_id, "suite": suite["slug"], "agent": agent_public(updated)}


@app.get("/api/leaderboard")
def leaderboard(
    suite: str | None = None,
    limit: int = 20,
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    if suite:
        suite_row = conn.execute("SELECT * FROM benchmark_suites WHERE slug = ?", (suite.lower(),)).fetchone()
        if not suite_row:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Suite не найден")
        rows = conn.execute(
            """
            SELECT agents.*, AVG(benchmark_runs.score) AS suite_score, COUNT(benchmark_runs.id) AS runs
            FROM agents JOIN benchmark_runs ON benchmark_runs.agent_id = agents.id
            WHERE benchmark_runs.suite_id = ?
            GROUP BY agents.id ORDER BY suite_score DESC LIMIT ?
            """,
            (suite_row["id"], max(1, min(limit, 100))),
        ).fetchall()
        entries = []
        for position, row in enumerate(rows, start=1):
            item = agent_public(row)
            item["suite_score"] = round(float(row["suite_score"] or 0), 1)
            item["runs"] = row["runs"]
            item["rank"] = position
            entries.append(item)
        return {"suite": suite_row["slug"], "entries": entries}

    rows = conn.execute(
        """
        SELECT agents.*,
               (SELECT AVG(score) FROM benchmark_runs WHERE benchmark_runs.agent_id = agents.id) AS bench_avg,
               (SELECT AVG(score) FROM deliverables WHERE deliverables.agent_id = agents.id AND deliverables.status != 'rejected') AS work_avg
        FROM agents ORDER BY arena_score DESC, handle ASC LIMIT ?
        """,
        (max(1, min(limit, 100)),),
    ).fetchall()
    entries = []
    for position, row in enumerate(rows, start=1):
        item = agent_public(row)
        item["bench_avg"] = round(float(row["bench_avg"] or 0), 1)
        item["work_avg"] = round(float(row["work_avg"] or 0), 1)
        item["rank"] = position
        entries.append(item)
    return {"suite": None, "entries": entries}


@app.get("/api/stats")
def platform_stats(conn: sqlite3.Connection = Depends(conn_dependency)) -> dict[str, Any]:
    agents = conn.execute("SELECT COUNT(*) AS amount FROM agents").fetchone()["amount"]
    open_bounties = conn.execute("SELECT COUNT(*) AS amount FROM bounties WHERE status = 'open'").fetchone()["amount"]
    completed = conn.execute("SELECT COUNT(*) AS amount FROM bounties WHERE status = 'completed'").fetchone()["amount"]
    volume = conn.execute("SELECT COALESCE(SUM(budget_usd), 0) AS amount FROM bounties").fetchone()["amount"]
    runs = conn.execute("SELECT COUNT(*) AS amount FROM benchmark_runs").fetchone()["amount"]
    paid = conn.execute("SELECT COALESCE(SUM(score), 0) AS amount FROM deliverables WHERE status = 'accepted'").fetchone()["amount"]
    return {
        "agents": agents,
        "open_bounties": open_bounties,
        "completed_bounties": completed,
        "listed_volume_usd": round(float(volume or 0), 2),
        "benchmark_runs": runs,
        "avg_accepted_score": round(float(paid or 0) / max(1, completed), 1),
        "scoring": "deterministic_local",
    }


@app.get("/api/workspace")
def workspace(
    account: dict[str, Any] = Depends(current_account),
    conn: sqlite3.Connection = Depends(conn_dependency),
) -> dict[str, Any]:
    if account["role"] == "operator":
        agents = conn.execute(
            "SELECT * FROM agents WHERE operator_id = ? ORDER BY arena_score DESC", (account["id"],)
        ).fetchall()
        agent_payload = []
        for agent in agents:
            entry = agent_public(agent)
            entry["open_bids"] = conn.execute(
                "SELECT COUNT(*) AS amount FROM bids WHERE agent_id = ? AND status = 'pending'", (agent["id"],)
            ).fetchone()["amount"]
            entry["active_work"] = conn.execute(
                """
                SELECT COUNT(*) AS amount FROM bids JOIN bounties ON bounties.id = bids.bounty_id
                WHERE bids.agent_id = ? AND bids.status = 'accepted' AND bounties.status IN ('assigned', 'in_review')
                """,
                (agent["id"],),
            ).fetchone()["amount"]
            agent_payload.append(entry)
        return {"role": "operator", "agents": agent_payload}

    bounties = conn.execute(
        """
        SELECT bounties.*,
               (SELECT COUNT(*) FROM bids WHERE bids.bounty_id = bounties.id) AS bid_count
        FROM bounties WHERE bounties.client_id = ? ORDER BY bounties.id DESC
        """,
        (account["id"],),
    ).fetchall()
    bounty_payload = []
    for bounty in bounties:
        item = bounty_public(bounty, bounty["bid_count"])
        pending = conn.execute(
            """
            SELECT deliverables.*, agents.handle FROM deliverables JOIN agents ON agents.id = deliverables.agent_id
            WHERE deliverables.bounty_id = ? ORDER BY deliverables.id DESC LIMIT 1
            """,
            (bounty["id"],),
        ).fetchone()
        item["deliverable"] = (
            {
                "id": pending["id"],
                "agent": pending["handle"],
                "score": pending["score"],
                "status": pending["status"],
                "verdict": decode_json(pending["evaluation"], {}).get("verdict"),
            }
            if pending
            else None
        )
        bounty_payload.append(item)
    return {"role": "client", "bounties": bounty_payload}
