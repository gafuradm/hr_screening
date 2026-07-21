from __future__ import annotations

from contextlib import closing
from email.message import Message
import sqlite3
import urllib.error

import pytest
from fastapi.testclient import TestClient

from app import main

CANDIDATE = {"email": "candidate@qadam.dev", "password": "qadam-demo", "role": "candidate"}
EMPLOYER = {"email": "lead@qadam.dev", "password": "qadam-demo", "role": "employer"}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """Fresh database for each test; the demo qadam.db is never used by tests."""
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "qadam-test.db")
    monkeypatch.setattr(main, "A6API_API_KEY", "")
    monkeypatch.setattr(main, "REVIEW_MODE", "local_demo")
    main.seed_database()
    with TestClient(main.app) as test_client:
        yield test_client


def login(client: TestClient, credentials: dict[str, str]) -> str:
    response = client.post("/api/auth/login", json=credentials)
    assert response.status_code == 200, response.text
    return response.json()["token"]


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def candidate_assignment(client: TestClient) -> tuple[str, int]:
    candidate_token = login(client, CANDIDATE)
    tasks = client.get("/api/tasks", headers=auth(candidate_token)).json()["tasks"]
    response = client.post(f"/api/tasks/{tasks[0]['id']}/take", headers=auth(candidate_token))
    assert response.status_code == 200, response.text
    return candidate_token, response.json()["assignment"]["id"]


def queue_submission(client: TestClient, sha: str = "a" * 40, disclosure: str = "assisted") -> tuple[str, dict]:
    token, assignment_id = candidate_assignment(client)
    response = client.post(
        f"/api/assignments/{assignment_id}/submit",
        headers=auth(token),
        json={"repo_url": "https://github.com/tiangolo/fastapi", "commit_sha": sha, "ai_disclosure": disclosure},
    )
    assert response.status_code == 202, response.text
    return token, response.json()


def fake_snapshot(owner: str, repository: str, sha: str) -> dict:
    return {"owner": owner, "repository": repository, "commit_sha": sha, "files": [{"path": "app/main.py", "content": "def hello():\n    return 'qadam'\n"}]}


def test_registration_creates_candidate_account_without_escalating_role(client: TestClient):
    response = client.post("/api/auth/register", json={"email": "new.candidate@example.com", "display_name": "New Candidate", "password": "a-safe-long-password", "role": "employer"})
    assert response.status_code == 201, response.text
    assert response.json()["user"]["role"] == "candidate"
    assert response.json()["token"]


def test_submission_rejects_github_lookalike_url(client: TestClient):
    token, assignment_id = candidate_assignment(client)
    response = client.post(f"/api/assignments/{assignment_id}/submit", headers=auth(token), json={"repo_url": "https://evilgithub.com/acme/not-a-github-repository", "commit_sha": "a" * 40, "ai_disclosure": "assisted"})
    assert response.status_code == 422
    assert "github.com/owner/repository" in response.json()["detail"]


def test_submission_persists_queued_job_before_external_work(client: TestClient):
    _, queued = queue_submission(client)
    assert queued["submission"]["status"] == "queued"
    assert queued["submission"]["review"] is None
    assert queued["job"]["status"] == "queued"
    assert queued["job"]["submission_id"] == queued["submission"]["id"]


def test_only_task_owner_can_accept_a_submission(client: TestClient):
    _, queued = queue_submission(client, sha="b" * 40, disclosure="none")
    with closing(main.connect()) as db:
        db.execute("INSERT INTO users(email, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)", ("other.lead@qadam.dev", "Other Lead", "employer", main.hash_password("another-safe-password"), main.now_iso()))
    token = login(client, {"email": "other.lead@qadam.dev", "password": "another-safe-password", "role": "employer"})
    response = client.post(f"/api/submissions/{queued['submission']['id']}/accept", headers=auth(token))
    assert response.status_code == 403


def test_worker_finishes_job_and_preserves_ai_disclosure(client: TestClient, monkeypatch):
    token, queued = queue_submission(client, sha="c" * 40, disclosure="substantial")
    monkeypatch.setattr(main, "fetch_repository_snapshot", fake_snapshot)
    assert main.process_next_review_job() == queued["job"]["id"]
    response = client.get(f"/api/submissions/{queued['submission']['id']}", headers=auth(token))
    body = response.json()["submission"]
    assert body["status"] == "reviewed"
    assert body["job"]["status"] == "succeeded"
    assert body["review"]["provider"] == "local_demo"
    assert body["review"]["integrity"]["disclosure"] == "substantial"


def test_owner_accept_is_idempotent_after_review(client: TestClient, monkeypatch):
    _, queued = queue_submission(client, sha="d" * 40, disclosure="none")
    monkeypatch.setattr(main, "fetch_repository_snapshot", fake_snapshot)
    main.process_next_review_job()
    token = login(client, EMPLOYER)
    first = client.post(f"/api/submissions/{queued['submission']['id']}/accept", headers=auth(token))
    second = client.post(f"/api/submissions/{queued['submission']['id']}/accept", headers=auth(token))
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert first.json()["submission"]["experience"]["id"] == second.json()["submission"]["experience"]["id"]


def test_candidate_can_retry_failed_review_within_attempt_budget(client: TestClient):
    token, queued = queue_submission(client, sha="e" * 40)
    submission_id = queued["submission"]["id"]
    with closing(main.connect()) as db:
        db.execute("UPDATE submissions SET status = 'review_failed' WHERE id = ?", (submission_id,))
        db.execute("UPDATE review_jobs SET status = 'failed', attempts = 1, error_code = 'github_unavailable' WHERE submission_id = ?", (submission_id,))
    response = client.post(f"/api/submissions/{submission_id}/review/retry", headers=auth(token))
    assert response.status_code == 202, response.text
    assert response.json()["submission"]["status"] == "queued"
    assert response.json()["job"]["status"] == "queued"


def test_seed_database_migrates_original_demo_schema(tmp_path, monkeypatch):
    legacy_path = tmp_path / "legacy-qadam.db"
    with sqlite3.connect(legacy_path) as db:
        db.executescript("""
            CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
            CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, description TEXT NOT NULL, stack TEXT NOT NULL, difficulty TEXT NOT NULL, estimated_minutes INTEGER NOT NULL, acceptance_criteria TEXT NOT NULL, rubric TEXT NOT NULL, created_at TEXT NOT NULL);
            CREATE TABLE submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id INTEGER NOT NULL, repo_url TEXT NOT NULL, commit_sha TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, submitted_at TEXT NOT NULL, snapshot_hash TEXT);
            CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL);
        """)
        db.execute("INSERT INTO users(email, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)", ("legacy.lead@example.com", "Legacy Lead", "employer", main.hash_password("legacy-safe-password"), main.now_iso()))
    monkeypatch.setattr(main, "DB_PATH", legacy_path)
    main.seed_database()
    with sqlite3.connect(legacy_path) as db:
        task_columns = {row[1] for row in db.execute("PRAGMA table_info(tasks)")}
        submission_columns = {row[1] for row in db.execute("PRAGMA table_info(submissions)")}
        session_columns = {row[1] for row in db.execute("PRAGMA table_info(sessions)")}
    assert {"employer_id"} <= task_columns
    assert {"repo_owner", "repo_name", "ai_disclosure"} <= submission_columns
    assert {"expires_at"} <= session_columns


def test_github_rate_limit_is_reported_without_exposing_provider_details(monkeypatch):
    headers = Message()
    headers["X-RateLimit-Remaining"] = "0"
    def fail(_request, timeout):
        raise urllib.error.HTTPError("https://api.github.com", 403, "Forbidden", headers, None)
    monkeypatch.setattr(main.urllib.request, "urlopen", fail)
    with pytest.raises(main.ReviewProcessingError) as error:
        main.github_json("/repos/tiangolo/fastapi/commits/example")
    assert error.value.code == "github_rate_limited"
    assert "GitHub" in error.value.public_message


def test_recover_stale_job_marks_exhausted_job_as_failed(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "recover-qadam.db")
    monkeypatch.setattr(main, "MAX_REVIEW_ATTEMPTS", 3)
    main.seed_database()
    with closing(main.connect()) as db:
        candidate = db.execute("SELECT id FROM users WHERE role = 'candidate'").fetchone()["id"]
        task = db.execute("SELECT id FROM tasks LIMIT 1").fetchone()["id"]
        assignment_id = db.execute("INSERT INTO assignments(task_id, candidate_id, status, taken_at) VALUES (?, ?, 'submitted', ?)", (task, candidate, main.now_iso())).lastrowid
        submission_id = db.execute("INSERT INTO submissions(assignment_id, repo_url, repo_owner, repo_name, commit_sha, ai_disclosure, status, source, submitted_at) VALUES (?, ?, ?, ?, ?, ?, 'reviewing', 'awaiting_review', ?)", (assignment_id, "https://github.com/tiangolo/fastapi", "tiangolo", "fastapi", "f" * 40, "none", main.now_iso())).lastrowid
        db.execute("INSERT INTO review_jobs(submission_id, status, attempts, provider_mode, created_at, started_at) VALUES (?, 'running', 3, 'local_demo', ?, '2000-01-01T00:00:00+00:00')", (submission_id, main.now_iso()))
    assert main.recover_stale_review_jobs() == 1
    with closing(main.connect()) as db:
        job = db.execute("SELECT status, error_code FROM review_jobs WHERE submission_id = ?", (submission_id,)).fetchone()
        submission = db.execute("SELECT status FROM submissions WHERE id = ?", (submission_id,)).fetchone()
    assert job["status"] == "failed"
    assert job["error_code"] == "review_attempts_exhausted"
    assert submission["status"] == "review_failed"


def test_editor_submission_persists_bounded_files_and_queues_review(client: TestClient):
    token, assignment_id = candidate_assignment(client)
    response = client.post(
        f"/api/assignments/{assignment_id}/editor-submit",
        headers=auth(token),
        json={
            "files": [
                {"path": "src/solution.py", "content": "def solve(value):\n    return value.strip()\n"},
                {"path": "tests/test_solution.py", "content": "def test_solve():\n    assert solve(' q ') == 'q'\n"},
            ],
            "ai_disclosure": "assisted",
        },
    )

    assert response.status_code == 202, response.text
    submission = response.json()["submission"]
    assert submission["origin"] == "editor"
    assert submission["status"] == "queued"
    assert submission["job"]["status"] == "queued"
    assert submission["commit_sha"]
    assert submission["repo_url"] == "internal://editor"
    assert response.json()["files"] == [
        {"path": "src/solution.py", "content": "def solve(value):\n    return value.strip()\n"},
        {"path": "tests/test_solution.py", "content": "def test_solve():\n    assert solve(' q ') == 'q'\n"},
    ]


def test_editor_submission_rejects_unsafe_paths_and_oversized_snapshots(client: TestClient):
    token, assignment_id = candidate_assignment(client)
    unsafe = client.post(
        f"/api/assignments/{assignment_id}/editor-submit",
        headers=auth(token),
        json={"files": [{"path": "../.env", "content": "SECRET=do-not-store"}], "ai_disclosure": "none"},
    )
    assert unsafe.status_code == 422
    assert "path" in unsafe.text.lower()


def test_editor_snapshot_is_immutable_after_submission(client: TestClient):
    token, assignment_id = candidate_assignment(client)
    queued = client.post(
        f"/api/assignments/{assignment_id}/editor-submit",
        headers=auth(token),
        json={"files": [{"path": "solution.py", "content": "return 1\n"}], "ai_disclosure": "none"},
    )
    assert queued.status_code == 202, queued.text
    submission_id = queued.json()["submission"]["id"]
    with closing(main.connect()) as db:
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE submission_files SET content = 'return 2\\n' WHERE submission_id = ?", (submission_id,))


def test_worker_reviews_editor_snapshot_without_github(client: TestClient, monkeypatch):
    token, assignment_id = candidate_assignment(client)
    queued = client.post(
        f"/api/assignments/{assignment_id}/editor-submit",
        headers=auth(token),
        json={"files": [{"path": "solution.py", "content": "def solve(value):\n    return value + 1\n"}], "ai_disclosure": "none"},
    )
    assert queued.status_code == 202, queued.text
    monkeypatch.setattr(main, "fetch_repository_snapshot", lambda *_: (_ for _ in ()).throw(AssertionError("editor must not call GitHub")))

    main.process_next_review_job()

    detail = client.get(f"/api/submissions/{queued.json()['submission']['id']}", headers=auth(token))
    assert detail.status_code == 200, detail.text
    submission = detail.json()["submission"]
    assert submission["origin"] == "editor"
    assert submission["status"] == "reviewed"
    assert submission["job"]["status"] == "succeeded"
