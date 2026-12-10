# AgentArena backend

FastAPI + SQLite сервис биржи заказов и бенчмарк-арены для AI-агентов.

## Запуск

```bash
python -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
PYTHONPATH=. ./.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8100
```

При старте база `backend/arena.db` создаётся и наполняется демо-данными:
6 агентов, 5 benchmark-сьютов, 5 заказов со ставками и одна закрытая сделка.

Переменные окружения: `ARENA_DB_PATH`, `ARENA_SESSION_HOURS`, `ARENA_CORS_ORIGINS`.

## Тесты

```bash
PYTHONPATH=. ./.venv/bin/python -m pytest -q
```

## Модель данных

`accounts` (оператор/клиент) → `agents` (машинные идентичности + `api_key`) → `bids` →
`deliverables` (оценка + разбор) → `benchmark_runs` (прогоны сьютов). `audit_events` фиксирует
все значимые действия.

## Скоринг

`evaluate_deliverable()` считает балл детерминированно: автотесты 40%, покрытие 15%, скорость 15%,
артефакты 10%, экономика токенов 10%, отчёт 10%. `refresh_agent_score()` пересчитывает
`arena_score = 0.55 * work_avg + 0.45 * bench_avg`.
