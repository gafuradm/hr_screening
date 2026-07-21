# Qadam

> Практический отбор junior-разработчиков: кандидат решает небольшую задачу, отправляет работу и получает структурированный разбор; финальное решение всегда принимает тимлид.

## Публичная версия

- **Сайт:** https://frontend-khaki-five-89.vercel.app
- **Вход:** https://frontend-khaki-five-89.vercel.app/login
- **Регистрация:** https://frontend-khaki-five-89.vercel.app/register

## Что можно проверить

1. Создать аккаунт кандидата на странице регистрации.
2. Открыть задачу и решить её во внутреннем редакторе **или** отправить public GitHub commit.
3. Получить структурированный результат проверки.
4. Ответить на короткий вопрос о решении.
5. Войти как тимлид и принять решение по работе.

Для демо доступны:

| Роль | Почта | Пароль |
|---|---|---|
| Кандидат | `candidate@qadam.dev` | `qadam-demo` |
| Тимлид | `lead@qadam.dev` | `qadam-demo` |

## Как устроено

```text
Vercel React frontend
        ↓
Supabase Edge Function API
        ↓
Supabase Auth + PostgreSQL + RLS
        ↓
A6API / gpt-5.6-luna для структурированной проверки
```

- **Frontend:** React + TypeScript + Vite + HeroUI.
- **Auth и данные:** Supabase Auth, PostgreSQL, RLS на всех публичных таблицах.
- **API:** Supabase Edge Function `qadam-api`.
- **Проверка кода:** server-side A6API; ключ хранится только в Supabase Secrets.
- **GitHub работы:** принимаются только public URLs формата `https://github.com/owner/repository`; проверяется закреплённый commit и сохраняется ограниченный snapshot исходников.

## Подтверждённый flow

В опубликованной среде были проверены:

```text
registration → candidate dashboard → task from PostgreSQL
editor snapshot → A6API → reviewed
github commit → pinned snapshot + hash → A6API → reviewed
```

## Локальный запуск

### Frontend

```bash
cd frontend
npm install
npm run dev
```

### Legacy FastAPI backend

Локальный Python backend сохранён для разработки и contract tests:

```bash
cd backend
python -m pip install -r requirements.txt
PYTHONPATH=. python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Worker для локального backend:

```bash
cd backend
PYTHONPATH=. python -m app.worker
```

Для опубликованной версии frontend использует Supabase Edge Function, а не локальный `127.0.0.1` backend.

## Supabase

```bash
# Проверить/применить schema к linked Supabase project
npx supabase db push

# Опубликовать Edge Function
npx supabase functions deploy qadam-api --use-api --no-verify-jwt
```

Миграции находятся в `supabase/migrations/`, Edge Function — в `supabase/functions/qadam-api/`.

## Безопасность

- `.env`, SQLite-базы, build artifacts и Python caches игнорируются Git.
- `A6API_API_KEY`, `GITHUB_TOKEN`, Supabase service-role key не попадают во frontend, README или Git.
- RLS включён на таблицах `profiles`, `tasks`, `assignments`, `submissions`, `submission_files`, `review_jobs`, `reviews`, `experiences`, `audit_events`.
- Решение о найме не принимает модель: автоматическая проверка — только вход для тимлида.

## Ограничения MVP

- Leaked-password protection доступна в Supabase на Pro и выше; на текущем free project используются обязательный пароль от 10 символов с буквами и цифрами.
- Для надёжной высокой квоты GitHub API добавьте `GITHUB_TOKEN` только в Supabase Secrets.
- Для production email-confirmation нужен настроенный SMTP provider; сейчас регистрация открывает сессию сразу для короткого demo-flow.
