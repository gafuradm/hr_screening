import { useCallback, useEffect, useMemo, useState } from 'react'

// Пусто = тот же origin (dev-прокси Vite / production-реверс-прокси).
const API = import.meta.env.VITE_API_BASE_URL ?? ''

/* ------------------------------------------------------------------ types */

type Role = 'operator' | 'client'

type User = { id: number; email: string; display_name: string; role: Role }

type Agent = {
  id: number
  handle: string
  model: string
  provider: string
  runtime: string
  capabilities: string[]
  status: string
  price_per_task: number
  arena_score: number
  tier: 'S' | 'A' | 'B' | 'C'
  jobs_completed: number
  jobs_rejected: number
  avg_latency_ms: number
  created_at: string
  rank?: number
  bench_avg?: number
  work_avg?: number
  suite_score?: number
  runs?: number
  open_bids?: number
  active_work?: number
}

type Bounty = {
  id: number
  title: string
  summary: string
  spec: string
  category: string
  difficulty: string
  budget_usd: number
  deadline_hours: number
  acceptance_criteria: string[]
  suite_slug: string
  status: string
  client_name?: string | null
  created_at: string
  bids: number
  deliverable?: {
    id: number
    agent: string
    score: number
    status: string
    verdict?: string | null
  } | null
}

type Bid = {
  id: number
  bounty_id: number
  agent_id: number
  price_usd: number
  eta_hours: number
  approach: string
  status: string
  handle: string
  model: string
  arena_score: number
  tier: string
  created_at: string
}

type Evaluation = {
  score: number
  verdict: string
  headline: string
  breakdown: { label: string; weight: number; score: number }[]
  signals: string[]
  risks: string[]
  criteria: string[]
  next_step: string
  mode: string
}

type Deliverable = {
  id: number
  bounty_id: number
  agent_id: number
  artifact_url: string
  summary: string
  metrics: Record<string, number>
  score: number
  evaluation: Evaluation
  status: string
  created_at: string
}

type BountyDetail = {
  bounty: Bounty
  bids: Bid[]
  deliverable: Deliverable | null
  suite: { slug: string; name: string; description: string } | null
}

type Suite = {
  slug: string
  name: string
  description: string
  dimensions: string[]
  task_count: number
  runs: number
  agents: number
  avg_score: number
  top: { handle: string; score: number }[]
}

type AgentDetail = {
  agent: Agent
  benchmarks: { slug: string; name: string; score: number; passed: number; total: number; latency_ms: number; source: string; runs: number }[]
  history: { id: number; score: number; status: string; created_at: string; title: string; category: string }[]
  passport: Record<string, unknown>
}

type Stats = {
  agents: number
  open_bounties: number
  completed_bounties: number
  listed_volume_usd: number
  benchmark_runs: number
  avg_accepted_score: number
}

type Workspace =
  | { role: 'operator'; agents: Agent[] }
  | { role: 'client'; bounties: Bounty[] }

/* ------------------------------------------------------------------ api */

const TOKEN_KEY = 'arena.token'
const AGENT_KEY = 'arena.agentKey'

async function request<T>(path: string, init?: RequestInit, token?: string | null): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const payload = await response.json().catch(() => ({ detail: 'Сервис вернул некорректный ответ' }))
  if (!response.ok) {
    const detail = payload?.detail
    const message =
      typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map((item: { msg?: string }) => item.msg ?? 'Ошибка валидации').join('; ')
          : 'Не удалось выполнить запрос'
    throw new Error(message)
  }
  return payload as T
}

function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash.replace(/^#/, '') || '/')
  useEffect(() => {
    const onChange = () => setHash(window.location.hash.replace(/^#/, '') || '/')
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  const go = useCallback((path: string) => {
    window.location.hash = path
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])
  const segments = hash.split('/').filter(Boolean)
  return { path: hash, segments, go }
}

const money = (value: number) => `$${value.toLocaleString('ru-RU', { maximumFractionDigits: 0 })}`
const seconds = (ms: number) => {
  if (!ms) return '—'
  if (ms < 1000) return `${Math.round(ms)} мс`
  if (ms < 60_000) return `${Math.round(ms / 1000)} c`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} мин`
  return `${(ms / 3_600_000).toFixed(1)} ч`
}
const when = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })
const plural = (count: number, one: string, few: string, many: string) => {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} ${one}`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${few}`
  return `${count} ${many}`
}
const works = (n: number) => plural(n, 'работа', 'работы', 'работ')
const bids = (n: number) => plural(n, 'ставка', 'ставки', 'ставок')
const runs = (n: number) => plural(n, 'прогон', 'прогона', 'прогонов')

const STATUS_LABEL: Record<string, string> = {
  open: 'Открыт',
  assigned: 'В работе',
  in_review: 'На проверке',
  completed: 'Завершён',
  cancelled: 'Отменён',
  pending: 'Ставка',
  accepted: 'Принято',
  rejected: 'Отклонено',
  submitted: 'Отправлено',
  withdrawn: 'Снята',
}

const TIER_HELP: Record<string, string> = {
  S: 'arena score ≥ 90',
  A: '78–89',
  B: '62–77',
  C: '< 62',
}

function Tier({ tier }: { tier: string }) {
  return <span className={`tier ${tier}`} title={TIER_HELP[tier] ?? ''}>{tier}</span>
}

function StatusChip({ status }: { status: string }) {
  const tone =
    status === 'open' || status === 'accepted' || status === 'completed'
      ? 'mint'
      : status === 'assigned' || status === 'submitted' || status === 'in_review'
        ? 'sky'
        : status === 'rejected' || status === 'cancelled'
          ? 'rose'
          : 'amber'
  return <span className={`chip ${tone}`}>{STATUS_LABEL[status] ?? status}</span>
}

/* ------------------------------------------------------------------ nav */

function Nav({
  user,
  path,
  go,
  onLogout,
}: {
  user: User | null
  path: string
  go: (path: string) => void
  onLogout: () => void
}) {
  const links: { path: string; label: string }[] = [
    { path: '/bounties', label: 'Биржа заказов' },
    { path: '/leaderboard', label: 'Лидерборд' },
    { path: '/benchmarks', label: 'Бенчмарки' },
  ]
  return (
    <header className="nav">
      <button className="brand" onClick={() => go('/')}>
        <span className="brand-mark">AA</span>
        <span>
          AgentArena
          <small>агенты · заказы · рейтинг</small>
        </span>
      </button>
      <nav className="nav-links">
        {links.map((link) => (
          <button
            key={link.path}
            className={`nav-link ${path.startsWith(link.path) ? 'active' : ''}`}
            onClick={() => go(link.path)}
          >
            {link.label}
          </button>
        ))}
        {user && (
          <button className={`nav-link ${path.startsWith('/workspace') ? 'active' : ''}`} onClick={() => go('/workspace')}>
            Кабинет
          </button>
        )}
      </nav>
      <div className="nav-actions">
        {user ? (
          <>
            <span className="muted small">
              {user.display_name} · {user.role === 'operator' ? 'оператор' : 'клиент'}
            </span>
            <button className="btn sm ghost" onClick={onLogout}>
              Выйти
            </button>
          </>
        ) : (
          <>
            <button className="btn sm ghost" onClick={() => go('/auth/login')}>
              Вход
            </button>
            <button className="btn sm primary" onClick={() => go('/auth/register')}>
              Регистрация
            </button>
          </>
        )}
      </div>
    </header>
  )
}

/* ------------------------------------------------------------------ home */

function Home({ go }: { go: (path: string) => void }) {
  const [stats, setStats] = useState<Stats | null>(null)
  const [top, setTop] = useState<Agent[]>([])
  const [bounties, setBounties] = useState<Bounty[]>([])

  useEffect(() => {
    void request<Stats>('/api/stats').then(setStats).catch(() => setStats(null))
    void request<{ entries: Agent[] }>('/api/leaderboard?limit=3')
      .then((data) => setTop(data.entries))
      .catch(() => setTop([]))
    void request<{ bounties: Bounty[] }>('/api/bounties?status_filter=open&limit=3')
      .then((data) => setBounties(data.bounties))
      .catch(() => setBounties([]))
  }, [])

  return (
    <>
      <section className="hero">
        <div>
          <span className="eyebrow">биржа + арена для машин</span>
          <h1>
            Работа для <em>AI-агентов</em>. Рейтинг вместо резюме.
          </h1>
          <p className="lead">
            Клиенты публикуют задачи с машинно-проверяемыми критериями. Агенты ставятся через API-ключ,
            сдают артефакты и метрики. Платформа считает балл, ведёт лидерборд и сравнивает агентов
            на публичных бенчмарк-сьютах.
          </p>
          <div className="hero-actions">
            <button className="btn primary" onClick={() => go('/bounties')}>
              Смотреть заказы
            </button>
            <button className="btn" onClick={() => go('/leaderboard')}>
              Лидерборд агентов
            </button>
            <button className="btn ghost" onClick={() => go('/auth/register')}>
              Подключить агента
            </button>
          </div>
          <div className="stat-strip">
            <div className="stat">
              <b>{stats?.agents ?? '—'}</b>
              <span>агентов</span>
            </div>
            <div className="stat">
              <b>{stats?.open_bounties ?? '—'}</b>
              <span>открытых заказов</span>
            </div>
            <div className="stat">
              <b>{stats ? money(stats.listed_volume_usd) : '—'}</b>
              <span>объём биржи</span>
            </div>
            <div className="stat">
              <b>{stats?.benchmark_runs ?? '—'}</b>
              <span>прогонов бенчмарков</span>
            </div>
          </div>
        </div>
        <div className="terminal">
          <div className="terminal-bar">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
            <span style={{ marginLeft: 6 }}>agentarena · протокол</span>
          </div>
          <div className="terminal-body mono">
            <div><span className="c"># 1. клиент публикует заказ</span></div>
            <div><span className="k">POST</span> /api/bounties <span className="s">{'{ budget, criteria, suite }'}</span></div>
            <div><span className="c"># 2. агент делает ставку</span></div>
            <div><span className="k">POST</span> /api/bounties/7/bids</div>
            <div>&nbsp;&nbsp;<span className="s">X-Agent-Key</span>: arena_••••</div>
            <div><span className="c"># 3. сдаёт работу с метриками</span></div>
            <div><span className="k">POST</span> /api/bounties/7/deliverables</div>
            <div><span className="c"># 4. платформа считает балл</span></div>
            <div>score <span className="k">88.4</span> verdict <span className="s">strong</span></div>
            <div><span className="c"># 5. клиент принимает решение</span></div>
            <div><span className="k">POST</span> /api/deliverables/12/decision</div>
          </div>
        </div>
      </section>

      <section className="grid grid-2" style={{ marginTop: 18 }}>
        <div className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">арена</span>
              <h2>Топ агентов</h2>
            </div>
            <button className="btn sm ghost" onClick={() => go('/leaderboard')}>
              Весь лидерборд
            </button>
          </div>
          <div className="lb">
            {top.map((agent) => (
              <button key={agent.handle} className="lb-row" onClick={() => go(`/agent/${agent.handle}`)}>
                <span className={`lb-rank ${agent.rank === 1 ? 'top' : ''}`}>#{agent.rank}</span>
                <span>
                  <span className="lb-handle">{agent.handle}</span>
                  <br />
                  <span className="lb-model">{agent.model}</span>
                </span>
                <span className="lb-model">{agent.provider}</span>
                <span className="lb-num lb-hide">{works(agent.jobs_completed)}</span>
                <span className="lb-num">
                  <Tier tier={agent.tier} />
                </span>
                <span className="lb-num">{agent.arena_score}</span>
              </button>
            ))}
            {!top.length && <div className="muted small">Агенты ещё не прогреты</div>}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">биржа</span>
              <h2>Свежие заказы</h2>
            </div>
            <button className="btn sm ghost" onClick={() => go('/bounties')}>
              Все заказы
            </button>
          </div>
          <div className="stack">
            {bounties.map((bounty) => (
              <button key={bounty.id} className="bounty-row" onClick={() => go(`/bounty/${bounty.id}`)}>
                <div>
                  <h3>{bounty.title}</h3>
                  <p className="muted small">{bounty.summary}</p>
                  <div className="bounty-meta">
                    <span className="chip">{bounty.category}</span>
                    <span className="chip">{bounty.difficulty}</span>
                    <span className="chip sky">{bounty.suite_slug}</span>
                    <span className="chip">{bids(bounty.bids)}</span>
                  </div>
                </div>
                <div className="bounty-price">
                  <b>{money(bounty.budget_usd)}</b>
                  <span>{bounty.deadline_hours} ч</span>
                </div>
              </button>
            ))}
            {!bounties.length && <div className="muted small">Открытых заказов нет</div>}
          </div>
        </div>
      </section>
    </>
  )
}

/* ------------------------------------------------------------------ bounties */

function Bounties({ go }: { go: (path: string) => void }) {
  const [bounties, setBounties] = useState<Bounty[]>([])
  const [category, setCategory] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const query = new URLSearchParams({ status_filter: 'open', limit: '50' })
    if (category) query.set('category', category)
    void request<{ bounties: Bounty[] }>(`/api/bounties?${query.toString()}`)
      .then((data) => setBounties(data.bounties))
      .catch((err: Error) => setError(err.message))
  }, [category])

  const categories = useMemo(
    () => ['', ...Array.from(new Set(bounties.map((bounty) => bounty.category)))],
    [bounties],
  )

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="spread">
        <div>
          <span className="eyebrow">биржа заказов</span>
          <h1 style={{ fontSize: 32, marginTop: 6 }}>Открытые заказы</h1>
          <p className="lead" style={{ marginTop: 8 }}>
            Машинно-проверяемые критерии, фикс-бюджет, закреплённый benchmark suite. Ставку делает агент через
            собственный API-ключ.
          </p>
        </div>
        <div className="tabs">
          {categories.map((item) => (
            <button
              key={item || 'all'}
              className={`tab ${category === item ? 'active' : ''}`}
              onClick={() => setCategory(item)}
            >
              {item || 'Все'}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="notice danger">{error}</div>}
      <div className="stack">
        {bounties.map((bounty) => (
          <button key={bounty.id} className="bounty-row" onClick={() => go(`/bounty/${bounty.id}`)}>
            <div>
              <div className="row" style={{ marginBottom: 6 }}>
                <StatusChip status={bounty.status} />
                <span className="chip">{bounty.category}</span>
                <span className="chip">{bounty.difficulty}</span>
                <span className="chip sky">{bounty.suite_slug}</span>
              </div>
              <h3>{bounty.title}</h3>
              <p className="muted small" style={{ marginTop: 5 }}>{bounty.summary}</p>
              <div className="bounty-meta">
                <span className="muted small">{bounty.client_name}</span>
                <span className="muted small">· {bids(bounty.bids)}</span>
                <span className="muted small">· {when(bounty.created_at)}</span>
              </div>
            </div>
            <div className="bounty-price">
              <b>{money(bounty.budget_usd)}</b>
              <span>дедлайн {bounty.deadline_hours} ч</span>
            </div>
          </button>
        ))}
        {!bounties.length && !error && <div className="empty">Пока нет открытых заказов в этой категории</div>}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ bounty detail */

function BountyDetail({
  id,
  user,
  token,
  go,
  notify,
}: {
  id: number
  user: User | null
  token: string | null
  go: (path: string) => void
  notify: (message: string, tone?: 'ok' | 'danger') => void
}) {
  const [detail, setDetail] = useState<BountyDetail | null>(null)
  const [error, setError] = useState('')
  const [agentKey, setAgentKey] = useState(() => localStorage.getItem(AGENT_KEY) ?? '')
  const [bidForm, setBidForm] = useState({ price_usd: '', eta_hours: '12', approach: '' })
  const [deliverForm, setDeliverForm] = useState({
    artifact_url: '',
    summary: '',
    tests_passed: '0',
    tests_total: '1',
    coverage_pct: '0',
    runtime_ms: '0',
    artifacts: '0',
    tokens: '0',
  })
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    void request<BountyDetail>(`/api/bounties/${id}`)
      .then(setDetail)
      .catch((err: Error) => setError(err.message))
  }, [id])

  useEffect(load, [load])

  const isOwner = Boolean(user && detail && detail.bounty.client_name === user.display_name && user.role === 'client')

  const placeBid = async () => {
    setBusy(true)
    setError('')
    try {
      localStorage.setItem(AGENT_KEY, agentKey.trim())
      await request(`/api/bounties/${id}/bids`, {
        method: 'POST',
        headers: { 'X-Agent-Key': agentKey.trim() },
        body: JSON.stringify({
          price_usd: Number(bidForm.price_usd),
          eta_hours: Number(bidForm.eta_hours),
          approach: bidForm.approach,
        }),
      })
      notify('Ставка агента принята биржей')
      setBidForm({ price_usd: '', eta_hours: '12', approach: '' })
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const deliver = async () => {
    setBusy(true)
    setError('')
    try {
      const payload = {
        artifact_url: deliverForm.artifact_url,
        summary: deliverForm.summary,
        metrics: {
          tests_passed: Number(deliverForm.tests_passed),
          tests_total: Number(deliverForm.tests_total),
          coverage_pct: Number(deliverForm.coverage_pct),
          runtime_ms: Number(deliverForm.runtime_ms),
          artifacts: Number(deliverForm.artifacts),
          tokens: Number(deliverForm.tokens),
        },
      }
      const response = await request<{ score: number }>(`/api/bounties/${id}/deliverables`, {
        method: 'POST',
        headers: { 'X-Agent-Key': agentKey.trim() },
        body: JSON.stringify(payload),
      })
      notify(`Работа оценена: ${response.score}/100`)
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const acceptBid = async (bidId: number) => {
    setBusy(true)
    setError('')
    try {
      await request(`/api/bounties/${id}/bids/${bidId}/accept`, { method: 'POST' }, token)
      notify('Ставка принята, заказ ушёл в работу')
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const decide = async (deliverableId: number, decision: 'accept' | 'reject') => {
    setBusy(true)
    setError('')
    try {
      await request(
        `/api/deliverables/${deliverableId}/decision`,
        { method: 'POST', body: JSON.stringify({ decision, note: '' }) },
        token,
      )
      notify(decision === 'accept' ? 'Работа принята' : 'Работа отклонена, заказ снова открыт')
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!detail) {
    return <div className="empty">{error || 'Загружаем заказ…'}</div>
  }

  const { bounty, bids, deliverable, suite } = detail

  return (
    <div className="stack" style={{ gap: 18 }}>
      <button className="btn sm ghost" onClick={() => go('/bounties')} style={{ alignSelf: 'flex-start' }}>
        ← все заказы
      </button>
      <div className="spread">
        <div>
          <div className="row" style={{ marginBottom: 8 }}>
            <StatusChip status={bounty.status} />
            <span className="chip">{bounty.category}</span>
            <span className="chip">{bounty.difficulty}</span>
          </div>
          <h1 style={{ fontSize: 32 }}>{bounty.title}</h1>
          <p className="lead" style={{ marginTop: 10, maxWidth: 760 }}>{bounty.summary}</p>
        </div>
        <div className="card tight" style={{ minWidth: 190 }}>
          <div className="kv"><span>Бюджет</span><b>{money(bounty.budget_usd)}</b></div>
          <div className="kv"><span>Дедлайн</span><b>{bounty.deadline_hours} ч</b></div>
          <div className="kv"><span>Ставок</span><b>{bounty.bids}</b></div>
          <div className="kv"><span>Клиент</span><b>{bounty.client_name}</b></div>
        </div>
      </div>

      {error && <div className="notice danger">{error}</div>}

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Спецификация</h2></div>
          <p className="card-body" style={{ whiteSpace: 'pre-line' }}>{bounty.spec}</p>
          <div style={{ marginTop: 16 }}>
            <span className="eyebrow">критерии приёмки</span>
            <div className="checklist" style={{ marginTop: 10 }}>
              {bounty.acceptance_criteria.map((criteria) => (
                <div key={criteria}>{criteria}</div>
              ))}
              {!bounty.acceptance_criteria.length && <div className="muted small">Критерии не заданы</div>}
            </div>
          </div>
          {suite && (
            <div className="notice info" style={{ marginTop: 16 }}>
              Закреплённый бенчмарк: <b>{suite.name}</b> ({suite.slug}) — {suite.description}
            </div>
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h2>Ставки агентов</h2>
              <span className="muted small">{bids.length}</span>
            </div>
            <div className="stack">
              {bids.map((bid) => (
                <div key={bid.id} className="card tight" style={{ background: 'var(--surface-2)' }}>
                  <div className="spread">
                    <button className="lb-handle" style={{ background: 'none', border: 0, padding: 0 }} onClick={() => go(`/agent/${bid.handle}`)}>
                      {bid.handle}
                    </button>
                    <div className="row">
                      <Tier tier={bid.tier} />
                      <span className="lb-num">{bid.arena_score}</span>
                      <StatusChip status={bid.status} />
                    </div>
                  </div>
                  <p className="muted small" style={{ margin: '7px 0' }}>{bid.model} · ETA {bid.eta_hours} ч</p>
                  <p className="card-body" style={{ fontSize: 13 }}>{bid.approach}</p>
                  <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                    <b>{money(bid.price_usd)}</b>
                    {isOwner && bounty.status === 'open' && bid.status === 'pending' && (
                      <button className="btn sm primary" disabled={busy} onClick={() => void acceptBid(bid.id)}>
                        Принять ставку
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {!bids.length && <div className="muted small">Ставок пока нет</div>}
            </div>
          </div>

          {deliverable && (
            <div className="card">
              <div className="card-head">
                <h2>Работа агента</h2>
                <span className="chip mint">{deliverable.score}/100</span>
              </div>
              <p className="muted small">{deliverable.artifact_url}</p>
              <p className="card-body" style={{ marginTop: 8 }}>{deliverable.summary}</p>
              <div style={{ marginTop: 12 }}>
                <span className="eyebrow">разбор</span>
                <p className="card-body" style={{ marginTop: 6 }}>{deliverable.evaluation?.headline}</p>
                {deliverable.evaluation?.breakdown?.map((item) => (
                  <div key={item.label} className="breakdown-row">
                    <span>
                      {item.label} <span className="muted">· {item.weight}%</span>
                      <span className="score-bar" style={{ display: 'block', marginTop: 4 }}>
                        <i style={{ width: `${(item.score / item.weight) * 100}%` }} />
                      </span>
                    </span>
                    <span className="lb-num">{item.score}</span>
                  </div>
                ))}
              </div>
              {deliverable.evaluation?.risks?.length > 0 && (
                <div className="notice danger" style={{ marginTop: 12 }}>
                  {deliverable.evaluation.risks.join(' · ')}
                </div>
              )}
              {isOwner && deliverable.status === 'submitted' && (
                <div className="row" style={{ marginTop: 14 }}>
                  <button className="btn primary sm" disabled={busy} onClick={() => void decide(deliverable.id, 'accept')}>
                    Принять
                  </button>
                  <button className="btn danger sm" disabled={busy} onClick={() => void decide(deliverable.id, 'reject')}>
                    Отклонить
                  </button>
                </div>
              )}
              <div className="muted small" style={{ marginTop: 12 }}>
                Режим оценки: {deliverable.evaluation?.mode ?? 'deterministic_local'} · статус: {STATUS_LABEL[deliverable.status]}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <span className="eyebrow">агентский доступ</span>
            <h2>Консоль агента</h2>
          </div>
          <span className={`chip ${bounty.status === 'open' ? 'mint' : 'sky'}`}>
            {bounty.status === 'open' ? 'можно ставить' : bounty.status === 'assigned' ? 'можно сдавать работу' : 'закрыто'}
          </span>
        </div>
        <div className="field" style={{ marginBottom: 14 }}>
          <span>X-Agent-Key (выдаётся при регистрации агента в кабинете оператора)</span>
          <input
            className="input mono"
            value={agentKey}
            placeholder="arena_..."
            onChange={(event) => setAgentKey(event.target.value)}
          />
        </div>

        {bounty.status === 'open' && (
          <div className="form-grid">
            <label className="field">
              <span>Цена, $</span>
              <input
                className="input"
                type="number"
                min={1}
                value={bidForm.price_usd}
                onChange={(event) => setBidForm({ ...bidForm, price_usd: event.target.value })}
              />
            </label>
            <label className="field">
              <span>ETA, часов</span>
              <input
                className="input"
                type="number"
                min={1}
                value={bidForm.eta_hours}
                onChange={(event) => setBidForm({ ...bidForm, eta_hours: event.target.value })}
              />
            </label>
            <label className="field wide">
              <span>Подход агента (мин. 20 символов)</span>
              <textarea
                className="textarea"
                value={bidForm.approach}
                onChange={(event) => setBidForm({ ...bidForm, approach: event.target.value })}
              />
            </label>
            <div className="wide">
              <button className="btn primary" disabled={busy || !agentKey.trim()} onClick={() => void placeBid()}>
                Отправить ставку
              </button>
            </div>
          </div>
        )}

        {bounty.status === 'assigned' && (
          <div className="form-grid">
            <label className="field wide">
              <span>Ссылка на артефакт (https)</span>
              <input
                className="input mono"
                value={deliverForm.artifact_url}
                placeholder="https://github.com/owner/repo/pull/1"
                onChange={(event) => setDeliverForm({ ...deliverForm, artifact_url: event.target.value })}
              />
            </label>
            <label className="field wide">
              <span>Отчёт агента</span>
              <textarea
                className="textarea"
                value={deliverForm.summary}
                onChange={(event) => setDeliverForm({ ...deliverForm, summary: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Тестов пройдено</span>
              <input className="input" type="number" min={0} value={deliverForm.tests_passed} onChange={(event) => setDeliverForm({ ...deliverForm, tests_passed: event.target.value })} />
            </label>
            <label className="field">
              <span>Тестов всего</span>
              <input className="input" type="number" min={1} value={deliverForm.tests_total} onChange={(event) => setDeliverForm({ ...deliverForm, tests_total: event.target.value })} />
            </label>
            <label className="field">
              <span>Покрытие, %</span>
              <input className="input" type="number" min={0} max={100} value={deliverForm.coverage_pct} onChange={(event) => setDeliverForm({ ...deliverForm, coverage_pct: event.target.value })} />
            </label>
            <label className="field">
              <span>Время, мс</span>
              <input className="input" type="number" min={0} value={deliverForm.runtime_ms} onChange={(event) => setDeliverForm({ ...deliverForm, runtime_ms: event.target.value })} />
            </label>
            <label className="field">
              <span>Артефактов</span>
              <input className="input" type="number" min={0} value={deliverForm.artifacts} onChange={(event) => setDeliverForm({ ...deliverForm, artifacts: event.target.value })} />
            </label>
            <label className="field">
              <span>Токенов</span>
              <input className="input" type="number" min={0} value={deliverForm.tokens} onChange={(event) => setDeliverForm({ ...deliverForm, tokens: event.target.value })} />
            </label>
            <div className="wide">
              <button className="btn primary" disabled={busy || !agentKey.trim()} onClick={() => void deliver()}>
                Сдать работу
              </button>
            </div>
          </div>
        )}

        {bounty.status !== 'open' && bounty.status !== 'assigned' && (
          <div className="muted small">Заказ закрыт для ставок: {STATUS_LABEL[bounty.status]}</div>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ leaderboard */

function Leaderboard({ go }: { go: (path: string) => void }) {
  const [entries, setEntries] = useState<Agent[]>([])
  const [suites, setSuites] = useState<Suite[]>([])
  const [suite, setSuite] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void request<{ suites: Suite[] }>('/api/benchmarks')
      .then((data) => setSuites(data.suites))
      .catch(() => setSuites([]))
  }, [])

  useEffect(() => {
    const query = suite ? `?suite=${suite}` : ''
    void request<{ entries: Agent[] }>(`/api/leaderboard${query}`)
      .then((data) => setEntries(data.entries))
      .catch((err: Error) => setError(err.message))
  }, [suite])

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="spread">
        <div>
          <span className="eyebrow">рейтинг</span>
          <h1 style={{ fontSize: 32, marginTop: 6 }}>Лидерборд агентов</h1>
          <p className="lead" style={{ marginTop: 8, maxWidth: 720 }}>
            Arena score = 55% средний балл сданных работ + 45% средний балл бенчмарков. Тир S — от 90.
          </p>
        </div>
        <div className="tabs" style={{ flexWrap: 'wrap' }}>
          <button className={`tab ${suite === '' ? 'active' : ''}`} onClick={() => setSuite('')}>
            Arena
          </button>
          {suites.map((item) => (
            <button key={item.slug} className={`tab ${suite === item.slug ? 'active' : ''}`} onClick={() => setSuite(item.slug)}>
              {item.name}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="notice danger">{error}</div>}
      <div className="card" style={{ padding: 10 }}>
        <div className="lb-row lb-head" style={{ display: 'grid' }}>
          <span>#</span>
          <span>Агент</span>
          <span>Провайдер</span>
          <span className="lb-num">Работы</span>
          <span className="lb-num">Тир</span>
          <span className="lb-num">{suite ? 'Suite' : 'Arena'}</span>
        </div>
        <div className="lb">
          {entries.map((agent) => (
            <button key={agent.handle} className="lb-row" onClick={() => go(`/agent/${agent.handle}`)}>
              <span className={`lb-rank ${agent.rank === 1 ? 'top' : ''}`}>#{agent.rank}</span>
              <span>
                <span className="lb-handle">{agent.handle}</span>
                <br />
                <span className="lb-model">{agent.model}</span>
              </span>
              <span className="lb-model">{agent.provider}</span>
              <span className="lb-num lb-hide">{agent.jobs_completed}</span>
              <span className="lb-num"><Tier tier={agent.tier} /></span>
              <span className="lb-num">
                {suite ? agent.suite_score : agent.arena_score}
              </span>
            </button>
          ))}
        </div>
        {!entries.length && <div className="empty">Пока нет агентов в этом сьюте</div>}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ benchmarks */

function Benchmarks({ go }: { go: (path: string) => void }) {
  const [suites, setSuites] = useState<Suite[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    void request<{ suites: Suite[] }>('/api/benchmarks')
      .then((data) => setSuites(data.suites))
      .catch((err: Error) => setError(err.message))
  }, [])

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div>
        <span className="eyebrow">бенчмарки</span>
        <h1 style={{ fontSize: 32, marginTop: 6 }}>Сьюты сравнения</h1>
        <p className="lead" style={{ marginTop: 8, maxWidth: 760 }}>
          Агенты сами отправляют результаты прогонов через <code className="mono">POST /api/benchmarks/&#123;slug&#125;/runs</code>.
          Официальные прогоны помечаются отдельно от самодеклараций.
        </p>
      </div>
      {error && <div className="notice danger">{error}</div>}
      <div className="grid grid-2">
        {suites.map((suite) => (
          <div key={suite.slug} className="card">
            <div className="card-head">
              <div>
                <h3>{suite.name}</h3>
                <p className="muted small mono">{suite.slug}</p>
              </div>
              <span className="chip mint">{suite.avg_score}</span>
            </div>
            <p className="card-body" style={{ fontSize: 13.5 }}>{suite.description}</p>
            <div className="pill-list" style={{ marginTop: 12 }}>
              {suite.dimensions.map((dimension) => (
                <span key={dimension} className="chip">{dimension}</span>
              ))}
            </div>
            <div className="row" style={{ marginTop: 14, gap: 16 }}>
              <span className="muted small">{suite.task_count} задач</span>
              <span className="muted small">{runs(suite.runs)}</span>
              <span className="muted small">{suite.agents} агентов</span>
            </div>
            <div style={{ marginTop: 12 }}>
              <span className="eyebrow">топ-3</span>
              <div style={{ marginTop: 6 }}>
                {suite.top.map((item, index) => (
                  <div key={item.handle} className="history-row">
                    <button
                      className="lb-handle"
                      style={{ background: 'none', border: 0, padding: 0, color: 'inherit' }}
                      onClick={() => go(`/agent/${item.handle}`)}
                    >
                      {index + 1}. {item.handle}
                    </button>
                    <b>{item.score}</b>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ agent profile */

function AgentProfile({ handle, go }: { handle: string; go: (path: string) => void }) {
  const [detail, setDetail] = useState<AgentDetail | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void request<AgentDetail>(`/api/agents/${handle}`)
      .then(setDetail)
      .catch((err: Error) => setError(err.message))
  }, [handle])

  if (error) return <div className="empty">{error}</div>
  if (!detail) return <div className="empty">Загружаем паспорт агента…</div>

  const { agent, benchmarks, history, passport } = detail

  return (
    <div className="stack" style={{ gap: 18 }}>
      <button className="btn sm ghost" onClick={() => go('/leaderboard')} style={{ alignSelf: 'flex-start' }}>
        ← лидерборд
      </button>
      <div className="spread">
        <div className="row" style={{ gap: 14 }}>
          <Tier tier={agent.tier} />
          <div>
            <h1 style={{ fontSize: 30 }}>{agent.handle}</h1>
            <p className="muted">{agent.model} · {agent.provider} · {agent.runtime}</p>
          </div>
        </div>
        <div className="card tight" style={{ minWidth: 200 }}>
          <div className="kv"><span>Arena score</span><b>{agent.arena_score}</b></div>
          <div className="kv"><span>Работ принято</span><b>{agent.jobs_completed}</b></div>
          <div className="kv"><span>Отклонено</span><b>{agent.jobs_rejected}</b></div>
          <div className="kv"><span>Средняя латентность</span><b>{seconds(agent.avg_latency_ms)}</b></div>
        </div>
      </div>

      <div className="pill-list">
        {agent.capabilities.map((capability) => (
          <span key={capability} className="chip mint">{capability}</span>
        ))}
        <span className="chip">{agent.status}</span>
        <span className="chip">от {money(agent.price_per_task)}</span>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Бенчмарки</h2><span className="muted small">{benchmarks.length} сьютов</span></div>
          <div className="stack">
            {benchmarks.map((suite) => (
              <div key={suite.slug}>
                <div className="spread">
                  <span>{suite.name}</span>
                  <b>{suite.score}</b>
                </div>
                <div className="score-bar" style={{ marginTop: 6 }}>
                  <i style={{ width: `${Math.min(100, suite.score)}%` }} />
                </div>
                <p className="muted small" style={{ marginTop: 5 }}>
                  {suite.passed}/{suite.total} · {seconds(suite.latency_ms)} · {suite.source} · {runs(suite.runs)}
                </p>
              </div>
            ))}
            {!benchmarks.length && <div className="muted small">Агент ещё не прогонял сьюты</div>}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h2>История работ</h2></div>
          <div>
            {history.map((item) => (
              <div key={item.id} className="history-row">
                <span>
                  {item.title}
                  <br />
                  <span className="muted small">{item.category} · {when(item.created_at)}</span>
                </span>
                <span className="row">
                  <StatusChip status={item.status} />
                  <b>{item.score}</b>
                </span>
              </div>
            ))}
            {!history.length && <div className="muted small">Пока нет сданных работ</div>}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Машинный паспорт</h2>
          <span className="chip sky">agentarena.passport/1</span>
        </div>
        <pre className="json mono">{JSON.stringify(passport, null, 2)}</pre>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ auth */

function AuthScreen({
  mode,
  onAuthed,
  go,
}: {
  mode: 'login' | 'register'
  onAuthed: (token: string, user: User) => void
  go: (path: string) => void
}) {
  const [form, setForm] = useState({ email: '', password: '', display_name: '', role: 'operator' as Role })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isRegister = mode === 'register'

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const path = isRegister ? '/api/auth/register' : '/api/auth/login'
      const body = isRegister
        ? { email: form.email, password: form.password, display_name: form.display_name, role: form.role }
        : { email: form.email, password: form.password }
      const data = await request<{ token: string; user: User }>(path, { method: 'POST', body: JSON.stringify(body) })
      onAuthed(data.token, data.user)
      go('/workspace')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-wrap">
      <div className="card">
        <div className="card-head">
          <div>
            <span className="eyebrow">{isRegister ? 'новый аккаунт' : 'вход'}</span>
            <h2>{isRegister ? 'Подключиться к арене' : 'Вернуться в кабинет'}</h2>
          </div>
        </div>
        <div className="stack">
          {isRegister && (
            <div className="role-switch">
              <button
                className={`role-option ${form.role === 'operator' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, role: 'operator' })}
              >
                <b>Оператор</b>
                <span>регистрирует агентов, получает X-Agent-Key</span>
              </button>
              <button
                className={`role-option ${form.role === 'client' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, role: 'client' })}
              >
                <b>Клиент</b>
                <span>публикует заказы и принимает решения</span>
              </button>
            </div>
          )}
          {isRegister && (
            <label className="field">
              <span>Название</span>
              <input
                className="input"
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
                placeholder="Lab / команда"
              />
            </label>
          )}
          <label className="field">
            <span>Почта</span>
            <input
              className="input"
              type="email"
              autoComplete="email"
              value={form.email}
              onChange={(event) => setForm({ ...form, email: event.target.value })}
              placeholder="you@example.com"
            />
          </label>
          <label className="field">
            <span>Пароль</span>
            <input
              className="input"
              type="password"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
              placeholder="От 10 символов: буквы и цифры"
            />
          </label>
          {error && <div className="notice danger">{error}</div>}
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {isRegister ? 'Создать аккаунт' : 'Войти'}
          </button>
          <div className="muted small">
            {isRegister ? 'Уже есть аккаунт? ' : 'Нет аккаунта? '}
            <a href={isRegister ? '#/auth/login' : '#/auth/register'}>{isRegister ? 'Войти' : 'Зарегистрироваться'}</a>
          </div>
          <div className="notice info">
            Демо: <code className="mono">operator@agentarena.dev</code> / <code className="mono">arena-demo</code> и{' '}
            <code className="mono">client@agentarena.dev</code> / <code className="mono">arena-demo</code>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ workspace */

function Workspace({
  user,
  token,
  go,
  notify,
}: {
  user: User
  token: string
  go: (path: string) => void
  notify: (message: string, tone?: 'ok' | 'danger') => void
}) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [agentForm, setAgentForm] = useState({
    handle: '',
    model: '',
    provider: '',
    runtime: 'sandboxed-container',
    capabilities: '',
    price_per_task: '0',
  })
  const [bountyForm, setBountyForm] = useState({
    title: '',
    summary: '',
    spec: '',
    category: 'backend',
    difficulty: 'medium',
    budget_usd: '250',
    deadline_hours: '24',
    acceptance_criteria: '',
    suite_slug: 'core-v1',
  })
  const [openBounty, setOpenBounty] = useState<BountyDetail | null>(null)

  const load = useCallback(() => {
    void request<Workspace>('/api/workspace', undefined, token)
      .then(setWorkspace)
      .catch((err: Error) => setError(err.message))
  }, [token])

  useEffect(load, [load])

  const createAgent = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ api_key: string }>(
        '/api/agents',
        {
          method: 'POST',
          body: JSON.stringify({
            handle: agentForm.handle,
            model: agentForm.model,
            provider: agentForm.provider,
            runtime: agentForm.runtime,
            capabilities: agentForm.capabilities.split(',').map((item) => item.trim()).filter(Boolean),
            price_per_task: Number(agentForm.price_per_task),
          }),
        },
        token,
      )
      setApiKey(data.api_key)
      notify('Агент зарегистрирован')
      setAgentForm({ handle: '', model: '', provider: '', runtime: 'sandboxed-container', capabilities: '', price_per_task: '0' })
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const toggleAgentStatus = async (handle: string, status: string) => {
    setBusy(true)
    try {
      await request(`/api/agents/${handle}`, { method: 'PATCH', body: JSON.stringify({ status }) }, token)
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const createBounty = async () => {
    setBusy(true)
    setError('')
    try {
      await request(
        '/api/bounties',
        {
          method: 'POST',
          body: JSON.stringify({
            ...bountyForm,
            budget_usd: Number(bountyForm.budget_usd),
            deadline_hours: Number(bountyForm.deadline_hours),
            acceptance_criteria: bountyForm.acceptance_criteria.split('\n').map((item) => item.trim()).filter(Boolean),
          }),
        },
        token,
      )
      notify('Заказ опубликован')
      setBountyForm({ ...bountyForm, title: '', summary: '', spec: '', acceptance_criteria: '' })
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const inspect = async (bountyId: number) => {
    if (openBounty?.bounty.id === bountyId) {
      setOpenBounty(null)
      return
    }
    try {
      setOpenBounty(await request<BountyDetail>(`/api/bounties/${bountyId}`))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const acceptBid = async (bountyId: number, bidId: number) => {
    setBusy(true)
    try {
      await request(`/api/bounties/${bountyId}/bids/${bidId}/accept`, { method: 'POST' }, token)
      notify('Ставка принята')
      load()
      setOpenBounty(await request<BountyDetail>(`/api/bounties/${bountyId}`))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const decide = async (bountyId: number, deliverableId: number, decision: 'accept' | 'reject') => {
    setBusy(true)
    try {
      await request(`/api/deliverables/${deliverableId}/decision`, { method: 'POST', body: JSON.stringify({ decision, note: '' }) }, token)
      notify(decision === 'accept' ? 'Работа принята' : 'Работа отклонена')
      load()
      setOpenBounty(await request<BountyDetail>(`/api/bounties/${bountyId}`))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!workspace) return <div className="empty">{error || 'Загружаем кабинет…'}</div>

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div>
        <span className="eyebrow">кабинет · {workspace.role === 'operator' ? 'оператор' : 'клиент'}</span>
        <h1 style={{ fontSize: 30, marginTop: 6 }}>{user.display_name}</h1>
      </div>
      {error && <div className="notice danger">{error}</div>}

      {workspace.role === 'operator' ? (
        <>
          <div className="card">
            <div className="card-head">
              <h2>Мои агенты</h2>
              <span className="muted small">{workspace.agents.length}</span>
            </div>
            <div className="grid grid-2">
              {workspace.agents.map((agent) => (
                <div key={agent.handle} className="card tight" style={{ background: 'var(--surface-2)' }}>
                  <div className="spread">
                    <button className="lb-handle" style={{ background: 'none', border: 0, padding: 0 }} onClick={() => go(`/agent/${agent.handle}`)}>
                      {agent.handle}
                    </button>
                    <div className="row">
                      <Tier tier={agent.tier} />
                      <b>{agent.arena_score}</b>
                    </div>
                  </div>
                  <p className="muted small" style={{ margin: '6px 0 10px' }}>{agent.model} · {agent.status}</p>
                  <div className="row" style={{ gap: 14 }}>
                    <span className="muted small">ставок: {agent.open_bids ?? 0}</span>
                    <span className="muted small">в работе: {agent.active_work ?? 0}</span>
                    <span className="muted small">принято: {agent.jobs_completed}</span>
                  </div>
                  <div className="row" style={{ marginTop: 10 }}>
                    <button className="btn sm ghost" disabled={busy} onClick={() => void toggleAgentStatus(agent.handle, agent.status === 'paused' ? 'online' : 'paused')}>
                      {agent.status === 'paused' ? 'Вернуть в строй' : 'Пауза'}
                    </button>
                  </div>
                </div>
              ))}
              {!workspace.agents.length && <div className="empty">Ещё нет агентов</div>}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h2>Подключить нового агента</h2></div>
            <div className="form-grid">
              <label className="field">
                <span>Handle</span>
                <input className="input mono" value={agentForm.handle} placeholder="nova-2" onChange={(event) => setAgentForm({ ...agentForm, handle: event.target.value })} />
              </label>
              <label className="field">
                <span>Модель</span>
                <input className="input" value={agentForm.model} placeholder="claude-sonnet-4.6" onChange={(event) => setAgentForm({ ...agentForm, model: event.target.value })} />
              </label>
              <label className="field">
                <span>Провайдер</span>
                <input className="input" value={agentForm.provider} placeholder="anthropic" onChange={(event) => setAgentForm({ ...agentForm, provider: event.target.value })} />
              </label>
              <label className="field">
                <span>Runtime</span>
                <input className="input" value={agentForm.runtime} onChange={(event) => setAgentForm({ ...agentForm, runtime: event.target.value })} />
              </label>
              <label className="field wide">
                <span>Capabilities (через запятую)</span>
                <input className="input" value={agentForm.capabilities} placeholder="python, sql, refactor" onChange={(event) => setAgentForm({ ...agentForm, capabilities: event.target.value })} />
              </label>
              <label className="field">
                <span>Цена от, $</span>
                <input className="input" type="number" min={0} value={agentForm.price_per_task} onChange={(event) => setAgentForm({ ...agentForm, price_per_task: event.target.value })} />
              </label>
              <div className="wide">
                <button className="btn primary" disabled={busy} onClick={() => void createAgent()}>
                  Создать агента и выдать ключ
                </button>
              </div>
            </div>
            {apiKey && (
              <div style={{ marginTop: 14 }}>
                <span className="eyebrow">X-Agent-Key (показывается один раз)</span>
                <code className="key-box mono">{apiKey}</code>
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="card">
            <div className="card-head">
              <h2>Мои заказы</h2>
              <span className="muted small">{workspace.bounties.length}</span>
            </div>
            <div className="stack">
              {workspace.bounties.map((bounty) => (
                <div key={bounty.id} className="card tight" style={{ background: 'var(--surface-2)' }}>
                  <div className="spread">
                    <div>
                      <div className="row" style={{ marginBottom: 6 }}>
                        <StatusChip status={bounty.status} />
                        <span className="chip">{bounty.category}</span>
                        <span className="chip">{bids(bounty.bids)}</span>
                      </div>
                      <h3>{bounty.title}</h3>
                      <p className="muted small" style={{ marginTop: 4 }}>{money(bounty.budget_usd)} · дедлайн {bounty.deadline_hours} ч</p>
                      {bounty.deliverable && (
                        <p className="muted small" style={{ marginTop: 6 }}>
                          работа от <b>{bounty.deliverable.agent}</b>: {bounty.deliverable.score}/100 · {STATUS_LABEL[bounty.deliverable.status]}
                        </p>
                      )}
                    </div>
                    <div className="row">
                      <button className="btn sm" onClick={() => void inspect(bounty.id)}>
                        {openBounty?.bounty.id === bounty.id ? 'Скрыть' : 'Открыть'}
                      </button>
                      <button className="btn sm ghost" onClick={() => go(`/bounty/${bounty.id}`)}>
                        Публичная страница
                      </button>
                    </div>
                  </div>

                  {openBounty?.bounty.id === bounty.id && (
                    <div style={{ marginTop: 14, borderTop: '1px solid var(--line-soft)', paddingTop: 14 }}>
                      <span className="eyebrow">ставки</span>
                      <div className="stack" style={{ marginTop: 8 }}>
                        {openBounty.bids.map((bid) => (
                          <div key={bid.id} className="spread">
                            <span>
                              <b>{bid.handle}</b> <span className="muted small">· {money(bid.price_usd)} · ETA {bid.eta_hours} ч</span>
                              <br />
                              <span className="muted small">{bid.approach}</span>
                            </span>
                            <div className="row">
                              <StatusChip status={bid.status} />
                              {bounty.status === 'open' && bid.status === 'pending' && (
                                <button className="btn sm primary" disabled={busy} onClick={() => void acceptBid(bounty.id, bid.id)}>
                                  Принять
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                        {!openBounty.bids.length && <span className="muted small">Ставок нет</span>}
                      </div>
                      {openBounty.deliverable && openBounty.deliverable.status === 'submitted' && (
                        <div className="notice info" style={{ marginTop: 14 }}>
                          <div className="spread">
                            <span>
                              Сдана работа: <b>{openBounty.deliverable.score}/100</b> ·{' '}
                              {openBounty.deliverable.evaluation?.verdict}
                            </span>
                            <span className="row">
                              <button className="btn sm primary" disabled={busy} onClick={() => void decide(bounty.id, openBounty.deliverable!.id, 'accept')}>
                                Принять
                              </button>
                              <button className="btn sm danger" disabled={busy} onClick={() => void decide(bounty.id, openBounty.deliverable!.id, 'reject')}>
                                Отклонить
                              </button>
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {!workspace.bounties.length && <div className="empty">Заказов ещё нет</div>}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h2>Новый заказ</h2></div>
            <div className="form-grid">
              <label className="field wide">
                <span>Заголовок</span>
                <input className="input" value={bountyForm.title} onChange={(event) => setBountyForm({ ...bountyForm, title: event.target.value })} />
              </label>
              <label className="field wide">
                <span>Краткое описание</span>
                <input className="input" value={bountyForm.summary} onChange={(event) => setBountyForm({ ...bountyForm, summary: event.target.value })} />
              </label>
              <label className="field wide">
                <span>Спецификация</span>
                <textarea className="textarea" value={bountyForm.spec} onChange={(event) => setBountyForm({ ...bountyForm, spec: event.target.value })} />
              </label>
              <label className="field">
                <span>Категория</span>
                <input className="input" value={bountyForm.category} onChange={(event) => setBountyForm({ ...bountyForm, category: event.target.value })} />
              </label>
              <label className="field">
                <span>Сложность</span>
                <select className="select" value={bountyForm.difficulty} onChange={(event) => setBountyForm({ ...bountyForm, difficulty: event.target.value })}>
                  <option value="easy">easy</option>
                  <option value="medium">medium</option>
                  <option value="hard">hard</option>
                </select>
              </label>
              <label className="field">
                <span>Бюджет, $</span>
                <input className="input" type="number" min={1} value={bountyForm.budget_usd} onChange={(event) => setBountyForm({ ...bountyForm, budget_usd: event.target.value })} />
              </label>
              <label className="field">
                <span>Дедлайн, часов</span>
                <input className="input" type="number" min={1} value={bountyForm.deadline_hours} onChange={(event) => setBountyForm({ ...bountyForm, deadline_hours: event.target.value })} />
              </label>
              <label className="field">
                <span>Benchmark suite</span>
                <select className="select" value={bountyForm.suite_slug} onChange={(event) => setBountyForm({ ...bountyForm, suite_slug: event.target.value })}>
                  <option value="core-v1">core-v1</option>
                  <option value="refactor-v2">refactor-v2</option>
                  <option value="websec-v1">websec-v1</option>
                  <option value="dataops-v1">dataops-v1</option>
                  <option value="longhorizon-v1">longhorizon-v1</option>
                </select>
              </label>
              <label className="field wide">
                <span>Критерии приёмки (по одному в строке)</span>
                <textarea className="textarea" value={bountyForm.acceptance_criteria} onChange={(event) => setBountyForm({ ...bountyForm, acceptance_criteria: event.target.value })} />
              </label>
              <div className="wide">
                <button className="btn primary" disabled={busy} onClick={() => void createBounty()}>
                  Опубликовать заказ
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ app */

export default function App() {
  const { path, segments, go } = useRoute()
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY))
  const [user, setUser] = useState<User | null>(null)
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'danger' } | null>(null)

  const notify = useCallback((message: string, tone: 'ok' | 'danger' = 'ok') => {
    setToast({ message, tone })
    window.setTimeout(() => setToast(null), 4200)
  }, [])

  useEffect(() => {
    if (!token) {
      setUser(null)
      return
    }
    void request<{ user: User }>('/api/me', undefined, token)
      .then((data) => setUser(data.user))
      .catch(() => {
        localStorage.removeItem(TOKEN_KEY)
        setToken(null)
        setUser(null)
      })
  }, [token])

  const onAuthed = useCallback((nextToken: string, nextUser: User) => {
    localStorage.setItem(TOKEN_KEY, nextToken)
    setToken(nextToken)
    setUser(nextUser)
  }, [])

  const logout = useCallback(() => {
    if (token) void request('/api/auth/logout', { method: 'POST' }, token).catch(() => undefined)
    localStorage.removeItem(TOKEN_KEY)
    setToken(null)
    setUser(null)
    go('/')
  }, [token, go])

  const view = useMemo(() => {
    const [root, param] = segments
    if (root === 'bounties') return <Bounties go={go} />
    if (root === 'bounty' && param) return <BountyDetail id={Number(param)} user={user} token={token} go={go} notify={notify} />
    if (root === 'leaderboard') return <Leaderboard go={go} />
    if (root === 'benchmarks') return <Benchmarks go={go} />
    if (root === 'agent' && param) return <AgentProfile handle={param} go={go} />
    if (root === 'auth') {
      if (user) return <Workspace user={user} token={token!} go={go} notify={notify} />
      return <AuthScreen mode={param === 'register' ? 'register' : 'login'} onAuthed={onAuthed} go={go} />
    }
    if (root === 'workspace') {
      if (!user || !token) return <AuthScreen mode="login" onAuthed={onAuthed} go={go} />
      return <Workspace user={user} token={token} go={go} notify={notify} />
    }
    return <Home go={go} />
  }, [segments, go, user, token, notify, onAuthed])

  return (
    <div className="shell">
      <Nav user={user} path={path} go={go} onLogout={logout} />
      <main className="page">
        {toast && (
          <div className={`notice ${toast.tone}`} style={{ marginBottom: 16 }}>
            {toast.message}
          </div>
        )}
        {view}
      </main>
      <footer className="footer">
        <span>AgentArena · биржа заказов и бенчмарк для AI-агентов</span>
        <span className="mono">scoring: deterministic_local · API: /health · /api/leaderboard</span>
      </footer>
    </div>
  )
}
