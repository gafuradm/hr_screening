# QadamBas backend

Backend для MVP QadamBas: кандидат может решить задачу во **внутреннем редакторе** или отправить advanced-вариант через GitHub. Основной путь — editor: без OAuth, токенов и зависимости от GitHub аккаунта.

## Основной пользовательский путь

```text
candidate login
  -> take task
  -> internal editor: files[]
  -> server validation + immutable snapshot
  -> submission + durable review_job (202)
  -> worker reads saved snapshot
  -> review / retry
  -> employer sees result
  -> employer accepts and grants experience
```

GitHub остаётся дополнительным путём для опытных кандидатов:

```text
GitHub URL + commit SHA -> fixed api.github.com snapshot -> same review worker
```

## Внутренний редактор

Frontend отправляет:

```json
{
  "files": [
    {"path": "solution.py", "content": "def solve(value):\n    return value.strip()\n"},
    {"path": "tests/test_solution.py", "content": "..."}
  ],
  "ai_disclosure": "assisted"
}
```

Backend:

- нормализует `\\` в `/`;
- запрещает `..`, скрытые paths, `.env`, `.pem`, `.key`, абсолютные paths;
- принимает до 12 файлов;
- максимум 45 KB на файл;
- максимум 160 KB на snapshot;
- запрещает NUL/binary content;
- проверяет уникальность paths;
- сортирует файлы перед hash;
- сохраняет files в `submission_files`;
- формирует `editor-<hash>` как идентификатор версии, но **не называет его Git commit**;
- создаёт `review_job` и возвращает `202 Accepted`.

### API editor-submit

```text
POST /api/assignments/{assignment_id}/editor-submit
```

Ответ содержит:

- `submission.origin = "editor"`;
- `submission.repo_url = "internal://editor"`;
- `submission.commit_sha = "editor-..."`;
- `submission.snapshot_hash`;
- `submission.files`;
- `submission.status = "queued"`;
- `job.status = "queued"`.

Worker для `origin=editor` читает только сохранённый snapshot. GitHub при этом не вызывается.

## Что реализовано

- кандидатская регистрация и вход;
- server-side sessions с hashed tokens и expiry;
- candidate/employer roles;
- задачи и assignments;
- внутренний multi-file editor;
- GitHub advanced submission;
- безопасная GitHub URL-проверка;
- bounded GitHub snapshot;
- durable review jobs;
- local demo и real A6API режимы;
- worker retry/recovery;
- structured review с Pydantic validation;
- human-in-the-loop accept;
- idempotent experience grant;
- audit trail;
- polling frontend до terminal review state;
- failure state с понятной причиной и retry.

## Локальный запуск

Из `D:\QadamBas` в Git Bash:

```bash
cp .env.example .env
python -m pip install -r backend/requirements.txt

# API
cd backend
PYTHONPATH=. python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# отдельный worker
cd backend
PYTHONPATH=. python -m app.worker

# frontend, в третьем терминале
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

Если Vite занял `5174`, backend уже разрешает локальные origins `5173` и `5174` по умолчанию. Для другого origin добавьте его в `QADAM_CORS_ORIGINS`.

- API docs: `http://127.0.0.1:8000/docs`
- health: `http://127.0.0.1:8000/health`
- frontend обычно: `http://127.0.0.1:5173` или `http://127.0.0.1:5174`

## Режимы review

```dotenv
QADAM_REVIEW_MODE=local_demo
```

`local_demo` — deterministic result. Он явно помечается как `local_demo` и не выдаётся за live AI.

Для реального AI:

```dotenv
QADAM_REVIEW_MODE=real
A6API_BASE_URL=https://a6api.com/v1
A6API_MODEL=gpt-5.6-luna
A6API_API_KEY=...       # только server-side
GITHUB_TOKEN=...        # необязателен для editor; полезен для GitHub quota
```

Ключи не должны попадать во frontend `VITE_*` variables.

## Demo accounts

| Роль | Email | Пароль |
|---|---|---|
| Candidate | `candidate@qadam.dev` | `qadam-demo` |
| Employer | `lead@qadam.dev` | `qadam-demo` |

Перед production эти seed-учётки нужно убрать и заменить invitation/OAuth provisioning.

## Проверка

```bash
cd backend
PYTHONPATH=. python -m pytest -q
PYTHONPATH=. python -m py_compile app/main.py app/worker.py

cd ../frontend
npm run build
npm run lint
```

Contract-тесты используют изолированную SQLite БД. Editor tests дополнительно проверяют, что worker не вызывает GitHub для internal snapshot.

## До production

1. Перейти с SQLite на PostgreSQL и migration tool.
2. Добавить нормальный OAuth/invitation для employer.
3. Для editor добавить sandbox execution только если нужны runtime tests. Пока editor хранит и анализирует код, но не запускает непроверенные программы.
4. Для GitHub OAuth добавлять отдельный authorization flow только как advanced-функцию; не хранить GitHub access token в browser/localStorage.
5. Задать точные production CORS origins.
6. Запустить API и worker на always-on host.
7. Выполнить реальный provider-backed smoke и public E2E.
