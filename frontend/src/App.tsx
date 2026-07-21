import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  ButtonGroup,
  Card,
  Chip,
  EmptyState,
  Form,
  Input,
  Label,
  TextArea,
  TextField,
} from '@heroui/react'
import {
  ArrowRight,
  BadgeCheck,
  BriefcaseBusiness,
  CheckCircle2,
  CircleAlert,
  Code2,
  FileCheck2,
  GitBranch,
  LogOut,
  SearchCheck,
  ShieldCheck,
  UserRound,
} from 'lucide-react'

const API = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000'

type Role = 'candidate' | 'employer'
type User = { id: number; email: string; display_name: string; role: Role }
type Task = {
  id: number
  title: string
  summary: string
  description: string
  stack: string
  difficulty: string
  estimated_minutes: number
  acceptance_criteria: string[]
  rubric: { label: string; weight: number }[]
  assignment_status?: string | null
}
type Assignment = {
  id: number
  task_id: number
  title: string
  stack: string
  status: string
  submission_id?: number | null
  submission_status?: string | null
}
type Experience = {
  id: number
  title: string
  score: number
  accepted_by_name: string
  created_at: string
}
type Evidence = {
  path: string
  line_start: number
  line_end: number
  severity: string
  observation: string
}
type ReviewPayload = {
  score: number
  dimension_scores: Record<string, number>
  pros: string[]
  cons: string[]
  evidence: Evidence[]
  verdict: string
  uncertainty: string
  next_step: string
}
type Integrity = {
  status: string
  confidence: string
  disclosure: string
  process_signals: string[]
  limitations: string[]
  questions: string[]
  answers: string[]
}
type ReviewJob = {
  id: number
  submission_id: number
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  attempts: number
  provider_mode: 'local_demo' | 'real' | string
  created_at: string
  started_at?: string | null
  finished_at?: string | null
  error_code?: string | null
  error_message?: string | null
}
type EditorFile = { path: string; content: string }
type Submission = {
  id: number
  assignment_id: number
  candidate_id: number
  candidate_name: string
  candidate_email: string
  task_id: number
  task_title: string
  task_summary: string
  repo_url: string
  commit_sha: string
  origin?: 'github' | 'editor' | string
  status: 'queued' | 'reviewing' | 'reviewed' | 'review_failed' | string
  source: string
  snapshot_hash?: string | null
  files?: EditorFile[]
  job?: ReviewJob | null
  review?: {
    score: number
    verdict: string
    provider: string
    model: string
    review: ReviewPayload
    integrity: Integrity
  } | null
  experience?: { id: number } | null
}
type EmployerRow = {
  id: number
  task_title: string
  candidate_name: string
  status: string
  score: number | null
  verdict: string
  provider: string
  commit_sha: string
  experience_id?: number | null
}

async function request<T>(path: string, token?: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  })
  const data = await response.json().catch(() => ({ detail: 'Сервис вернул некорректный ответ' }))
  if (!response.ok) throw new Error(data.detail || 'Не удалось выполнить действие')
  return data
}

const LABELS = {
  status: {
    in_progress: 'В работе', submitted: 'Отправлено', queued: 'Проверка в очереди', reviewing: 'Проверяем commit',
    reviewed: 'Проверка готова', review_failed: 'Проверка требует повтора', succeeded: 'Проверка готова', failed: 'Проверка не завершилась',
    accepted: 'Работа принята', understanding_confirmed: 'Ответ принят', needs_follow_up: 'Нужно уточнение',
    insufficient_evidence: 'Недостаточно данных', answer_submitted: 'Ответ отправлен', advisory_only: 'Нужна проверка тимлида',
  },
  verdict: {
    recommend: 'Можно переходить к собеседованию', recommend_with_conditions: 'Стоит уточнить несколько моментов',
    do_not_recommend: 'Работу нужно доработать', needs_manual_review: 'Нужна проверка тимлида',
  },
  dimension: { requirements: 'Требования', correctness: 'Решение задачи', code_quality: 'Качество кода', tests: 'Тесты', security: 'Надёжность' },
  confidence: { high: 'Высокая', medium: 'Средняя', low: 'Низкая' },
  disclosure: { none: 'Без AI-помощи', assisted: 'AI использовался как помощник', substantial: 'AI написал значительную часть' },
} as const

function label(group: keyof typeof LABELS, value?: string) {
  return value ? (LABELS[group] as Record<string, string>)[value] || value.replaceAll('_', ' ') : 'Результат готов'
}

function reviewSourceLabel(source?: string) { return source === 'a6api' ? 'Проверено автоматически' : 'Предварительный результат' }

function App() {
  const [path, setPath] = useState(() => window.location.pathname)
  const [token, setToken] = useState(() => localStorage.getItem('qadam-token') || '')
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(Boolean(token))
  const [error, setError] = useState('')

  const navigate = useCallback((nextPath: string) => {
    window.history.pushState({}, '', nextPath)
    setPath(nextPath)
    setError('')
  }, [])

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (!token) {
      setLoading(false)
      return
    }
    request<{ user: User }>('/api/me', token)
      .then((data) => setUser(data.user))
      .catch(() => {
        localStorage.removeItem('qadam-token')
        setToken('')
      })
      .finally(() => setLoading(false))
  }, [token])

  const onLogin = (nextToken: string, nextUser: User) => {
    localStorage.setItem('qadam-token', nextToken)
    setToken(nextToken)
    setUser(nextUser)
    setError('')
    navigate('/app')
  }

  const logout = () => {
    localStorage.removeItem('qadam-token')
    setToken('')
    setUser(null)
    navigate('/')
  }

  if (loading) return <LoadingScreen />
  if (!user) {
    if (path === '/login') return <AuthScreen mode="login" onLogin={onLogin} error={error} setError={setError} onNavigate={navigate} />
    if (path === '/register') return <AuthScreen mode="register" onLogin={onLogin} error={error} setError={setError} onNavigate={navigate} />
    return <LandingPage onNavigate={navigate} />
  }

  return (
    <div className="app-shell dark" data-theme="dark">
      <Topbar user={user} onLogout={logout} />
      {user.role === 'candidate' ? (
        <CandidateDashboard token={token} user={user} />
      ) : (
        <EmployerDashboard token={token} user={user} onOpenCandidateDemo={logout} />
      )}
    </div>
  )
}

function LoadingScreen() {
  return (
    <div className="app-shell dark loading-screen" data-theme="dark">
      <div className="brand"><span className="brand-mark">Q</span>Загружаем кабинет…</div>
    </div>
  )
}

function Topbar({ user, onLogout }: { user: User; onLogout: () => void }) {
  return (
    <header className="topbar">
      <div className="brand"><span className="brand-mark">Q</span>Qadam</div>
      <div className="topbar-meta">
        <span>{user.role === 'candidate' ? 'Кабинет кандидата' : 'Работы кандидатов'}</span>
        <strong>{user.display_name}</strong>
        <Button isIconOnly variant="ghost" aria-label="Выйти" onPress={onLogout}>
          <LogOut size={17} />
        </Button>
      </div>
    </header>
  )
}

function PublicHeader({ onNavigate, compact = false }: { onNavigate: (path: string) => void; compact?: boolean }) {
  return (
    <header className="public-header">
      <button className="brand brand-button" onClick={() => onNavigate('/')} aria-label="Qadam, на главную">
        <span className="brand-mark">Q</span>Qadam
      </button>
      {!compact && (
        <nav className="public-nav" aria-label="Основная навигация">
          <a href="#how-it-works">Как это работает</a>
          <a href="#for-whom">Для кого</a>
        </nav>
      )}
      <div className="public-actions">
        <Button variant="ghost" onPress={() => onNavigate('/login')}>Войти</Button>
        {!compact && <Button variant="primary" onPress={() => onNavigate('/register')}>Начать бесплатно</Button>}
      </div>
    </header>
  )
}

function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <div className="app-shell dark public-shell" data-theme="dark">
      <PublicHeader onNavigate={onNavigate} />
      <main>
        <section className="landing-hero">
          <div className="hero-copy reveal-up">
            <div className="eyebrow"><span className="eyebrow-dot" /> Практический отбор разработчиков</div>
            <h1>Покажите, что вы умеете, на реальной задаче.</h1>
            <p className="hero-lead">
              Qadam помогает кандидату показать навык делом, а компании — увидеть качество решения до собеседования.
            </p>
            <div className="hero-actions">
              <Button variant="primary" onPress={() => onNavigate('/register')}>Начать как кандидат <ArrowRight size={17} /></Button>
              <Button variant="ghost" onPress={() => onNavigate('/login')}>Войти в кабинет</Button>
            </div>
            <p className="hero-note">Короткая задача · GitHub commit · понятный разбор</p>
          </div>
          <div className="hero-proof reveal-up delay-1" aria-label="Как выглядит путь кандидата">
            <div className="proof-glow" />
            <div className="proof-window">
              <div className="proof-toolbar"><span className="window-dots"><i /><i /><i /></span><span>qadam / задача</span><Chip color="success" variant="soft">В работе</Chip></div>
              <div className="proof-body">
                <div className="proof-label">ЗАДАЧА КАНДИДАТА</div>
                <h2>Добавить проверку входных данных</h2>
                <p>Небольшая задача, по которой видно ход мысли и качество кода.</p>
                <div className="proof-code"><span>01</span><code><b>def</b> validate_user(payload):</code><span className="code-ok">✓</span></div>
                <div className="proof-code muted-code"><span>02</span><code>    <b>return</b> clean_payload(payload)</code></div>
                <div className="proof-footer"><span><GitBranch size={14} /> commit 9f4c2a1</span><span className="proof-status"><CheckCircle2 size={14} /> Отправлено</span></div>
              </div>
            </div>
            <div className="floating-note floating-note-top"><span className="mini-icon"><SearchCheck size={14} /></span><div><strong>Разбор готовится</strong><small>Проверяем именно этот commit</small></div></div>
            <div className="floating-note floating-note-bottom"><span className="mini-icon success-mini"><BadgeCheck size={14} /></span><div><strong>Решение за тимлидом</strong><small>Результат можно обсудить</small></div></div>
          </div>
        </section>

        <section className="landing-section process-section" id="how-it-works">
          <div className="section-intro"><div className="eyebrow">Три простых шага</div><h2>От первой задачи до понятного решения.</h2></div>
          <div className="process-list">
            {[
              ['01', 'Выберите задачу', 'Короткое задание с ясными требованиями и знакомым стеком.'],
              ['02', 'Отправьте работу', 'Добавьте ссылку на GitHub и commit, в котором находится ваше решение.'],
              ['03', 'Обсудите результат', 'Получите разбор кода. Тимлид задаст вопрос и сам примет решение.'],
            ].map(([number, title, text]) => (
              <article className="process-item" key={number}><span>{number}</span><div><h3>{title}</h3><p>{text}</p></div><ArrowRight size={18} /></article>
            ))}
          </div>
        </section>

        <section className="landing-section split-section" id="for-whom">
          <div className="audience-block candidate-audience"><div className="audience-icon"><UserRound size={19} /></div><div><div className="eyebrow">Для кандидата</div><h2>Меньше слов о навыках. Больше реальной работы.</h2><p>Выполните одну задачу, объясните своё решение и получите опыт, который подтверждён компанией.</p><button onClick={() => onNavigate('/register')}>Создать аккаунт <ArrowRight size={15} /></button></div></div>
          <div className="audience-block employer-audience"><div className="audience-icon"><BriefcaseBusiness size={19} /></div><div><div className="eyebrow">Для компании</div><h2>Смотрите на работу, а не только на резюме.</h2><p>В одном месте видны задача, commit, разбор и ответ кандидата. Финальное решение остаётся у тимлида.</p><button onClick={() => onNavigate('/login')}>Войти как тимлид <ArrowRight size={15} /></button></div></div>
        </section>
      </main>
      <footer className="public-footer"><span className="brand"><span className="brand-mark">Q</span>Qadam</span><span>Навык видно по работе.</span><button onClick={() => onNavigate('/login')}>Войти</button></footer>
    </div>
  )
}

function AuthScreen({
  mode,
  onLogin,
  error,
  setError,
  onNavigate,
}: {
  mode: 'login' | 'register'
  onLogin: (token: string, user: User) => void
  error: string
  setError: (value: string) => void
  onNavigate: (path: string) => void
}) {
  const isRegister = mode === 'register'
  const [role, setRole] = useState<Role>('candidate')
  const [name, setName] = useState('')
  const [email, setEmail] = useState(isRegister ? '' : 'candidate@qadam.dev')
  const [password, setPassword] = useState(isRegister ? '' : 'qadam-demo')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)

  const selectRole = (nextRole: Role) => {
    setRole(nextRole)
    setEmail(nextRole === 'candidate' ? 'candidate@qadam.dev' : 'lead@qadam.dev')
    setError('')
  }

  const submit = async () => {
    setBusy(true)
    setError('')
    if (isRegister && password !== confirmPassword) {
      setError('Пароли не совпадают')
      setBusy(false)
      return
    }
    if (isRegister && (password.length < 10 || !/[A-Za-zА-Яа-я]/.test(password) || !/\d/.test(password))) {
      setError('Пароль должен быть не короче 10 символов и содержать буквы и цифры')
      setBusy(false)
      return
    }
    try {
      const data = await request<{ token: string; user: User }>(isRegister ? '/api/auth/register' : '/api/auth/login', undefined, {
        method: 'POST',
        body: JSON.stringify(isRegister ? { display_name: name, email, password } : { email, password, role }),
      })
      onLogin(data.token, data.user)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : isRegister ? 'Не удалось создать аккаунт' : 'Не удалось войти')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-shell dark auth-shell" data-theme="dark">
      <PublicHeader onNavigate={onNavigate} compact />
      <main className="auth-layout">
        <section className="auth-side reveal-up">
          <button className="back-link" onClick={() => onNavigate('/')}><ArrowRight size={15} className="back-arrow" /> На главную</button>
          <div className="eyebrow"><span className="eyebrow-dot" /> Qadam</div>
          <h1>{isRegister ? 'Создайте место для своей первой работы.' : 'С возвращением.'}</h1>
          <p className="hero-lead">{isRegister ? 'Один аккаунт, одна задача и понятный следующий шаг. Начните с небольшой практики.' : 'Откройте кабинет и продолжите с того места, где остановились.'}</p>
          <div className="auth-promise"><CheckCircle2 size={17} /><span>Финальное решение всегда принимает человек.</span></div>
        </section>
        <Card className="panel auth-card reveal-up delay-1">
          <div className="auth-card-head"><div><div className="eyebrow">{isRegister ? 'Новый аккаунт' : 'Вход в Qadam'}</div><h2>{isRegister ? 'Начните с простого' : 'Откройте кабинет'}</h2></div><div className="auth-mark"><span>Q</span></div></div>
          {error && <Notice tone="danger">{error}</Notice>}
          {isRegister && <TextField fullWidth value={name} onChange={setName}><Label>Ваше имя</Label><Input required autoComplete="name" placeholder="Например, Алина" /></TextField>}
          {!isRegister && <ButtonGroup className="role-buttons auth-role-buttons" fullWidth variant="secondary"><Button variant={role === 'candidate' ? 'primary' : 'secondary'} onPress={() => selectRole('candidate')}><UserRound size={16} /> Кандидат</Button><Button variant={role === 'employer' ? 'primary' : 'secondary'} onPress={() => selectRole('employer')}><BriefcaseBusiness size={16} /> Тимлид</Button></ButtonGroup>}
          <Form className="form-stack" onSubmit={(event) => { event.preventDefault(); void submit() }}>
            <TextField fullWidth value={email} onChange={setEmail}><Label>Почта</Label><Input required type="email" autoComplete="email" placeholder="you@example.com" /></TextField>
            <TextField fullWidth value={password} onChange={setPassword}><Label>Пароль</Label><Input required type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} placeholder="От 10 символов: буквы и цифры" /></TextField>
            {isRegister && <TextField fullWidth value={confirmPassword} onChange={setConfirmPassword}><Label>Повторите пароль</Label><Input required type="password" autoComplete="new-password" placeholder="Введите пароль ещё раз" /></TextField>}
            <Button type="submit" variant="primary" fullWidth isDisabled={busy}>{busy ? (isRegister ? 'Создаём аккаунт…' : 'Входим…') : (isRegister ? 'Создать аккаунт' : 'Открыть кабинет')} <ArrowRight size={16} /></Button>
          </Form>
          {!isRegister && <div className="demo-note">Для демо можно войти готовым аккаунтом кандидата или тимлида.</div>}
          <p className="auth-switch">{isRegister ? 'Уже есть аккаунт?' : 'Впервые в Qadam?'} <button onClick={() => onNavigate(isRegister ? '/login' : '/register')}>{isRegister ? 'Войти' : 'Создать аккаунт'}</button></p>
        </Card>
      </main>
    </div>
  )
}

function CandidateDashboard({ token, user }: { token: string; user: User }) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [experiences, setExperiences] = useState<Experience[]>([])
  const [selectedTask, setSelectedTask] = useState<Task | null>(null)
  const [submissionMode, setSubmissionMode] = useState<'editor' | 'github'>('editor')
  const [selectedSubmission, setSelectedSubmission] = useState<Submission | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [taskData, overview] = await Promise.all([
        request<{ tasks: Task[] }>('/api/tasks', token),
        request<{ assignments: Assignment[]; experiences: Experience[] }>('/api/candidate/overview', token),
      ])
      setTasks(taskData.tasks)
      setAssignments(overview.assignments)
      setExperiences(overview.experiences)
      const submissionId = overview.assignments.find((item) => item.submission_id)?.submission_id
      if (submissionId) {
        const detail = await request<{ submission: Submission }>(`/api/submissions/${submissionId}`, token)
        setSelectedSubmission(detail.submission)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось загрузить кабинет')
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  const pendingSubmissionId = selectedSubmission && !['reviewed', 'review_failed'].includes(selectedSubmission.status)
    ? selectedSubmission.id
    : null

  useEffect(() => {
    if (!pendingSubmissionId) return
    let cancelled = false
    const refreshSubmission = async () => {
      try {
        const detail = await request<{ submission: Submission }>(`/api/submissions/${pendingSubmissionId}`, token)
        if (!cancelled) setSelectedSubmission(detail.submission)
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Не удалось обновить статус проверки')
      }
    }
    void refreshSubmission()
    const pollId = window.setInterval(() => { void refreshSubmission() }, 2500)
    return () => {
      cancelled = true
      window.clearInterval(pollId)
    }
  }, [pendingSubmissionId, token])

  const takeTask = async (task: Task) => {
    setBusy(true)
    setError('')
    try {
      await request(`/api/tasks/${task.id}/take`, token, { method: 'POST' })
      setSelectedTask(task)
      setMessage('Задача открыта. Решите её во внутреннем редакторе или отправьте GitHub commit.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось открыть задачу')
    } finally {
      setBusy(false)
    }
  }

  const activeAssignment = assignments.find((item) => item.task_id === selectedTask?.id) || assignments[0]

  return (
    <main className="page" data-testid="candidate-dashboard">
      <div className="page-heading">
        <div>
          <div className="eyebrow">Задания</div>
          <h1>Покажите навык на практике.</h1>
          <p className="lead">
            {user.display_name}, выберите короткую задачу, решите её во внутреннем редакторе или отправьте GitHub commit — затем ответьте на один вопрос по решению.
          </p>
        </div>
        <Chip color="accent" variant="soft">Ваш путь: задача → работа → решение</Chip>
      </div>

      {message && <Notice>{message}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}

      {selectedSubmission ? (
        <CandidateReview
          submission={selectedSubmission}
          token={token}
          onUpdated={(submission) => {
            setSelectedSubmission(submission)
            void load()
          }}
        />
      ) : selectedTask && activeAssignment ? (
        <>
          <div className="submission-mode-switch">
            <Button variant={submissionMode === 'editor' ? 'primary' : 'secondary'} onPress={() => setSubmissionMode('editor')}>
              <Code2 size={16} /> Внутренний редактор
            </Button>
            <Button variant={submissionMode === 'github' ? 'primary' : 'secondary'} onPress={() => setSubmissionMode('github')}>
              <GitBranch size={16} /> GitHub commit
            </Button>
          </div>
          {submissionMode === 'editor' ? (
            <EditorWorkspace
              task={selectedTask}
              assignment={activeAssignment}
              token={token}
              onSubmitted={(submission) => {
                setSelectedSubmission(submission)
                setMessage('Код сохранён. Проверка snapshot выполняется автоматически.')
                void load()
              }}
            />
          ) : (
            <SubmissionForm
              task={selectedTask}
              assignment={activeAssignment}
              token={token}
              onSubmitted={(submission) => {
                setSelectedSubmission(submission)
                setMessage('Commit отправлен. Проверка выполняется автоматически.')
                void load()
              }}
            />
          )}
        </>
      ) : (
        <section>
          <div className="section-heading">
            <div>
              <h2>Выберите задачу</h2>
              <p>Каждая задача проверяет один конкретный навык и занимает не больше часа.</p>
            </div>
            <Chip variant="soft">{tasks.length} {tasks.length === 1 ? 'задача' : 'задачи'}</Chip>
          </div>
          {tasks.length ? (
            <div className="task-grid">
              {tasks.map((task) => (
                <TaskCard key={task.id} task={task} busy={busy} onTake={takeTask} />
              ))}
            </div>
          ) : (
            <EmptyState className="empty-state panel">
              <Code2 size={26} />
              <h2>Новых задач пока нет</h2>
              <p>Как только компания добавит задачу, она появится здесь.</p>
            </EmptyState>
          )}
        </section>
      )}

      {experiences.length > 0 && (
        <section className="experience-section">
          <div className="section-heading">
            <div><h2>Принятые работы</h2><p>Работы, которые подтвердил тимлид.</p></div>
          </div>
          <div className="stack">
            {experiences.map((experience) => (
              <Card className="work-row" key={experience.id}>
                <div className="list-main">
                  <strong>{experience.title}</strong>
                  <span>Принял: {experience.accepted_by_name}</span>
                </div>
                <div className="row-status">
                  <Chip color="success" variant="soft">{experience.score}/10</Chip>
                  <BadgeCheck className="text-success" size={20} />
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}
      <FooterNote />
    </main>
  )
}

function TaskCard({ task, busy, onTake }: { task: Task; busy: boolean; onTake: (task: Task) => void }) {
  return (
    <Card className="panel task-card">
      <div className="task-card-top">
        <div className="icon-box"><Code2 size={18} /></div>
        <Chip variant="soft">{task.difficulty}</Chip>
      </div>
      <div className="task-copy">
        <h3>{task.title}</h3>
        <p>{task.summary}</p>
      </div>
      <div className="task-meta">
        <span>{task.stack}</span><span>•</span><span>около {task.estimated_minutes} минут</span>
      </div>
      <Button variant="secondary" fullWidth isDisabled={busy} onPress={() => onTake(task)}>
        {task.assignment_status ? 'Продолжить задачу' : 'Открыть задачу'} <ArrowRight size={15} />
      </Button>
    </Card>
  )
}

function EditorWorkspace({
  task,
  assignment,
  token,
  onSubmitted,
}: {
  task: Task
  assignment: Assignment
  token: string
  onSubmitted: (submission: Submission) => void
}) {
  const [files, setFiles] = useState<EditorFile[]>([
    { path: 'solution.py', content: 'def solve(value):\n    return value.strip()\n' },
    { path: 'tests/test_solution.py', content: 'def test_solve():\n    assert solve(\' q \') == \'q\'\n' },
  ])
  const [activePath, setActivePath] = useState(files[0].path)
  const [disclosure, setDisclosure] = useState('assisted')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const activeFile = files.find((file) => file.path === activePath) || files[0]

  const updateActiveContent = (content: string) => {
    setFiles((current) => current.map((file) => file.path === activePath ? { ...file, content } : file))
  }
  const addFile = () => {
    const path = `src/file-${files.length + 1}.py`
    setFiles((current) => [...current, { path, content: '# Напишите решение здесь\n' }])
    setActivePath(path)
  }
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ submission: Submission }>(`/api/assignments/${assignment.id}/editor-submit`, token, {
        method: 'POST', body: JSON.stringify({ files, ai_disclosure: disclosure }),
      })
      onSubmitted(data.submission)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось отправить код')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workspace-grid">
      <Card className="panel">
        <div className="panel-head">
          <div><span className="kicker">Внутренний редактор</span><h2>{task.title}</h2></div>
          <Chip color="accent" variant="soft">Без GitHub</Chip>
        </div>
        <div className="panel-body">
          <p className="body-copy">Решайте задачу прямо здесь. Мы сохраним снимок файлов и проверим именно его.</p>
          <div className="content-section">
            <h3>Что должно получиться</h3>
            <ul className="check-list">{task.acceptance_criteria.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div className="content-section">
            <h3>На что посмотрит проверка</h3>
            <div className="chip-list">{task.rubric.map((item) => <Chip variant="soft" key={item.label}>{item.label} · {item.weight}%</Chip>)}</div>
          </div>
        </div>
      </Card>
      <Card className="panel submit-panel editor-panel">
        <div className="panel-head">
          <div><span className="kicker">Рабочая область</span><h2>Напишите решение</h2></div>
          <Code2 size={23} className="text-accent" />
        </div>
        <div className="panel-body">
          <div className="editor-toolbar"><div className="editor-tabs">{files.map((file) => <Button key={file.path} variant={file.path === activePath ? 'primary' : 'secondary'} onPress={() => setActivePath(file.path)}>{file.path}</Button>)}</div><Button isIconOnly variant="ghost" aria-label="Добавить файл" onPress={addFile}>+</Button></div>
          <TextField fullWidth value={activeFile.content} onChange={updateActiveContent}>
            <Label>{activeFile.path}</Label>
            <TextArea rows={16} className="code-editor" />
          </TextField>
          <div className="choice-field">
            <Label>Как вы использовали AI при выполнении?</Label>
            <ButtonGroup className="choice-buttons" orientation="vertical" fullWidth variant="secondary">
              <Button variant={disclosure === 'none' ? 'primary' : 'secondary'} onPress={() => setDisclosure('none')}>Не использовал</Button>
              <Button variant={disclosure === 'assisted' ? 'primary' : 'secondary'} onPress={() => setDisclosure('assisted')}>Использовал как помощника</Button>
              <Button variant={disclosure === 'substantial' ? 'primary' : 'secondary'} onPress={() => setDisclosure('substantial')}>AI написал значительную часть</Button>
            </ButtonGroup>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          <Button variant="primary" fullWidth isDisabled={busy} onPress={() => void submit()}>{busy ? 'Сохраняем snapshot…' : 'Отправить решение на проверку'} <SearchCheck size={16} /></Button>
          <p className="privacy-note">Сохраняется только ваш текстовый snapshot. GitHub подключать не нужно.</p>
        </div>
      </Card>
    </div>
  )
}

function SubmissionForm({
  task,
  assignment,
  token,
  onSubmitted,
}: {
  task: Task
  assignment: Assignment
  token: string
  onSubmitted: (submission: Submission) => void
}) {
  const [repoUrl, setRepoUrl] = useState('https://github.com/tiangolo/fastapi')
  const [commitSha, setCommitSha] = useState('9f4c2a1')
  const [disclosure, setDisclosure] = useState('assisted')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ submission: Submission }>(
        `/api/assignments/${assignment.id}/submit`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ repo_url: repoUrl, commit_sha: commitSha, ai_disclosure: disclosure }),
        },
      )
      onSubmitted(data.submission)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось отправить работу')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workspace-grid">
      <Card className="panel">
        <div className="panel-head">
          <div className="panel-title">
            <div className="icon-box"><FileCheck2 size={18} /></div>
            <div><span className="kicker">Задача</span><h2>{task.title}</h2></div>
          </div>
          <Chip color="warning" variant="soft">В работе</Chip>
        </div>
        <div className="panel-body">
          <p className="body-copy">{task.description}</p>
          <div className="content-section">
            <h3>Что должно получиться</h3>
            <ul className="check-list">
              {task.acceptance_criteria.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
          <div className="content-section">
            <h3>На что посмотрит проверка</h3>
            <div className="chip-list">
              {task.rubric.map((item) => (
                <Chip variant="soft" key={item.label}>{item.label} · {item.weight}%</Chip>
              ))}
            </div>
          </div>
        </div>
      </Card>

      <Card className="panel submit-panel">
        <div className="panel-head">
          <div><span className="kicker">Готовая работа</span><h2>Отправьте commit</h2></div>
          <GitBranch size={23} className="text-accent" />
        </div>
        <div className="panel-body">
          <p className="panel-intro">Укажите публичный репозиторий и commit, в котором находится ваше решение.</p>
          {error && <Notice tone="danger">{error}</Notice>}
          <Form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <TextField fullWidth value={repoUrl} onChange={setRepoUrl}>
              <Label>Ссылка на GitHub-репозиторий</Label>
              <Input type="url" />
            </TextField>
            <TextField fullWidth value={commitSha} onChange={setCommitSha}>
              <Label>Идентификатор commit</Label>
              <Input className="mono-input" aria-describedby="commit-help" />
            </TextField>
            <p id="commit-help" className="field-help">Короткий идентификатор версии кода, которую нужно проверить.</p>

            <div className="choice-field">
              <Label>Как вы использовали AI при выполнении?</Label>
              <ButtonGroup className="choice-buttons" orientation="vertical" fullWidth variant="secondary">
                <Button variant={disclosure === 'none' ? 'primary' : 'secondary'} onPress={() => setDisclosure('none')}>
                  Не использовал
                </Button>
                <Button variant={disclosure === 'assisted' ? 'primary' : 'secondary'} onPress={() => setDisclosure('assisted')}>
                  Использовал как помощника
                </Button>
                <Button variant={disclosure === 'substantial' ? 'primary' : 'secondary'} onPress={() => setDisclosure('substantial')}>
                  AI написал значительную часть
                </Button>
              </ButtonGroup>
            </div>

            <Button type="submit" variant="primary" fullWidth isDisabled={busy}>
              {busy ? 'Проверяем работу…' : 'Отправить работу на проверку'} <SearchCheck size={16} />
            </Button>
          </Form>
          <p className="privacy-note">Qadam использует только указанную ссылку и commit для разбора этой задачи.</p>
        </div>
      </Card>
    </div>
  )
}

function CandidateReview({
  submission,
  token,
  onUpdated,
}: {
  submission: Submission
  token: string
  onUpdated: (submission: Submission) => void
}) {
  const [answer, setAnswer] = useState(
    'Я проверяю входные данные до сервисного слоя, чтобы основная логика получала корректные значения и возвращала понятные ошибки.',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const review = submission.review
  const isFailed = submission.status === 'review_failed' || submission.job?.status === 'failed'

  const retryReview = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ submission: Submission }>(`/api/submissions/${submission.id}/review/retry`, token, { method: 'POST' })
      onUpdated(data.submission)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось повторить проверку')
    } finally {
      setBusy(false)
    }
  }

  if (!review) {
    return (
      <EmptyState className="empty-state panel">
        <SearchCheck size={26} />
        <h2>{isFailed ? 'Проверка не завершилась' : label('status', submission.status)}</h2>
        <p>{isFailed
          ? submission.job?.error_message || 'Работу не удалось проверить. Повторите попытку.'
          : 'Проверяем именно указанный commit. Статус обновится автоматически.'}</p>
        {error && <Notice tone="danger">{error}</Notice>}
        {isFailed && (
          <Button variant="primary" isDisabled={busy} onPress={() => void retryReview()}>
            {busy ? 'Возвращаем в очередь…' : 'Повторить проверку'} <SearchCheck size={16} />
          </Button>
        )}
      </EmptyState>
    )
  }

  const submitAnswer = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ submission: Submission }>(`/api/submissions/${submission.id}/defense`, token, {
        method: 'POST',
        body: JSON.stringify({ answer }),
      })
      onUpdated(data.submission)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить ответ')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workspace-grid">
      <ReviewPanel submission={submission} />
      <Card className="panel">
        <div className="panel-head">
          <div><span className="kicker">Короткая защита</span><h2>{label('status', review.integrity.status)}</h2></div>
          <ShieldCheck size={23} className="text-accent" />
        </div>
        <div className="panel-body">
          <div className="chip-list">
            <Chip color="warning" variant="soft">Уверенность: {label('confidence', review.integrity.confidence)}</Chip>
            <Chip variant="soft">{label('disclosure', review.integrity.disclosure)}</Chip>
          </div>
          <div className="content-section first-section">
            <h3>Объясните своё решение</h3>
            <div className="question-box">{review.integrity.questions[0]}</div>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          <Form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault()
              void submitAnswer()
            }}
          >
            <TextField fullWidth value={answer} onChange={setAnswer}>
              <Label>Ваш ответ</Label>
              <TextArea rows={6} />
            </TextField>
            <Button type="submit" variant="primary" fullWidth isDisabled={busy}>
              {busy ? 'Сохраняем ответ…' : 'Отправить объяснение'} <CheckCircle2 size={16} />
            </Button>
          </Form>
          <p className="privacy-note">Тимлид увидит ваш ответ рядом с результатом проверки.</p>
        </div>
      </Card>
    </div>
  )
}

function ReviewPanel({ submission }: { submission: Submission }) {
  const payload = submission.review?.review
  if (!payload) return null

  return (
    <Card className="panel review-panel">
      <div className="panel-head">
        <div><span className="kicker">Разбор работы</span><h2>{submission.task_title}</h2></div>
        <Chip color="accent" variant="soft">{reviewSourceLabel(submission.source)}</Chip>
      </div>
      <div className="panel-body">
        <div className="review-summary">
          <div className="score"><strong>{payload.score}</strong><span>из 10</span></div>
          <div>
            <h3>{label('verdict', payload.verdict)}</h3>
            <p className="body-copy">{payload.next_step}</p>
          </div>
        </div>

        <div className="score-list">
          {Object.entries(payload.dimension_scores || {}).map(([name, score]) => (
            <div className="score-item" key={name}>
              <span>{label('dimension', name)}</span><strong>{score}/10</strong>
            </div>
          ))}
        </div>

        <div className="content-section">
          <h3>Что получилось хорошо</h3>
          <ul className="check-list positive-list">{payload.pros.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
        <div className="content-section">
          <h3>Что стоит обсудить</h3>
          <ul className="check-list warning-list">{payload.cons.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
        <div className="content-section">
          <h3>Где это видно в коде</h3>
          <div className="evidence-list">
            {payload.evidence.map((item) => (
              <div className="code-note" key={`${item.path}-${item.line_start}`}>
                <code>{item.path}:{item.line_start}–{item.line_end}</code>
                <p>{item.observation}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="commit-row">
          <span>{submission.origin === 'editor' ? 'Проверенный snapshot' : 'Проверенный commit'}</span><code>{submission.commit_sha}</code>
        </div>
      </div>
    </Card>
  )
}

function EmployerDashboard({
  token,
  user,
  onOpenCandidateDemo,
}: {
  token: string
  user: User
  onOpenCandidateDemo: () => void
}) {
  const [rows, setRows] = useState<EmployerRow[]>([])
  const [selected, setSelected] = useState<Submission | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await request<{ submissions: EmployerRow[] }>('/api/employer/submissions', token)
      setRows(data.submissions)
      const target = data.submissions[0]
      if (target) {
        const detail = await request<{ submission: Submission }>(`/api/submissions/${target.id}`, token)
        setSelected(detail.submission)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось загрузить работы')
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!rows.some((row) => row.status === 'queued' || row.status === 'reviewing')) return
    const pollId = window.setInterval(() => { void load() }, 3000)
    return () => window.clearInterval(pollId)
  }, [rows, load])

  const open = async (id: number) => {
    try {
      const detail = await request<{ submission: Submission }>(`/api/submissions/${id}`, token)
      setSelected(detail.submission)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось открыть работу')
    }
  }

  const accept = async () => {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      const data = await request<{ submission: Submission; message: string }>(
        `/api/submissions/${selected.id}/accept`,
        token,
        { method: 'POST' },
      )
      setSelected(data.submission)
      setMessage(data.message)
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось принять работу')
    } finally {
      setBusy(false)
    }
  }

  const accepted = rows.filter((row) => row.experience_id).length
  const average = useMemo(() => {
    const scoredRows = rows.filter((row) => row.status !== 'queued' && row.score != null)
    return scoredRows.length
      ? (scoredRows.reduce((sum, row) => sum + Number(row.score), 0) / scoredRows.length).toFixed(1)
      : null
  }, [rows])

  return (
    <main className="page" data-testid="employer-dashboard">
      <div className="page-heading">
        <div>
          <div className="eyebrow">Работы кандидатов</div>
          <h1>Сначала код. Потом решение.</h1>
          <p className="lead">
            {user.display_name}, здесь собраны выполненные задачи, результаты проверки и ответы кандидатов.
            Решение о принятии работы всегда остаётся за вами.
          </p>
        </div>
        <Chip color="success" variant="soft">Решение принимает тимлид</Chip>
      </div>

      {message && <Notice>{message}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}

      {rows.length === 0 ? (
        <EmptyState className="empty-state employer-empty panel">
          <div className="empty-icon"><FileCheck2 size={26} /></div>
          <h2>Пока никто не отправил работу</h2>
          <p>
            Для демо выйдите из кабинета тимлида, войдите как кандидат, откройте задачу и отправьте commit.
            После этого работа появится здесь.
          </p>
          <Button variant="primary" onPress={onOpenCandidateDemo}>
            Перейти к демо кандидата <ArrowRight size={16} />
          </Button>
        </EmptyState>
      ) : (
        <>
          <section className="metrics-strip" aria-label="Сводка по работам">
            <div><span>Работ получено</span><strong>{rows.length}</strong></div>
            <div><span>Средняя оценка</span><strong>{average ? `${average}/10` : '—'}</strong></div>
            <div><span>Принято</span><strong>{accepted}</strong></div>
          </section>

          <div className="employer-grid">
            <div className="submission-list">
              <div className="section-heading compact-heading">
                <div><h2>Все работы</h2><p>Выберите кандидата, чтобы открыть подробный разбор.</p></div>
              </div>
              <div className="stack">
                {rows.map((row) => (
                  <Button
                    className={`submission-row ${selected?.id === row.id ? 'selected-row' : ''}`}
                    variant="ghost"
                    fullWidth
                    key={row.id}
                    onPress={() => void open(row.id)}
                  >
                    <div className="list-main">
                      <strong>{row.candidate_name}</strong>
                      <span>{row.task_title} · commit {row.commit_sha}</span>
                    </div>
                    <div className="row-status">
                      <Chip color={row.experience_id ? 'success' : 'warning'} variant="soft">
                        {row.experience_id
                          ? 'Принято'
                          : row.status === 'queued'
                            ? 'Проверка в очереди'
                            : row.score != null
                              ? `${row.score}/10`
                              : 'Результат готовится'}
                      </Chip>
                      <ArrowRight size={16} />
                    </div>
                  </Button>
                ))}
              </div>
            </div>

            {selected && (
              <div className="stack">
                {selected.review ? <ReviewPanel submission={selected} /> : <PendingReview />}
                <Card className="panel decision-card">
                  <div className="panel-body">
                    <div className="decision-heading">
                      <div>
                        <span className="kicker">Ваше решение</span>
                        <h2>
                          {selected.experience
                            ? 'Работа принята'
                            : selected.review
                              ? 'Принять работу кандидата?'
                              : 'Проверка ещё идёт'}
                        </h2>
                      </div>
                      <BadgeCheck size={28} className={selected.experience ? 'text-success' : 'muted'} />
                    </div>
                    <p className="body-copy">
                      Проверка помогает быстрее разобраться в работе, но не принимает решение за вас.
                      Подтвердите работу, только если результат и объяснение кандидата вас устраивают.
                    </p>
                    <Button
                      variant={selected.review ? 'primary' : 'secondary'}
                      fullWidth
                      isDisabled={busy || !selected.review || Boolean(selected.experience)}
                      onPress={accept}
                    >
                      {selected.experience
                        ? 'Работа уже принята'
                        : !selected.review
                          ? 'Дождитесь результата проверки'
                          : busy
                            ? 'Сохраняем…'
                            : 'Принять работу и начислить опыт'}
                      {selected.review && !selected.experience && <BadgeCheck size={17} />}
                    </Button>
                  </div>
                </Card>
              </div>
            )}
          </div>
        </>
      )}
      <FooterNote />
    </main>
  )
}

function PendingReview() {
  return (
    <EmptyState className="empty-state panel pending-review">
      <SearchCheck size={26} />
      <h2>Разбор работы готовится</h2>
      <p>Когда результат появится, здесь будут оценка, сильные стороны и вопросы для кандидата.</p>
    </EmptyState>
  )
}

function Notice({ children, tone = 'success' }: { children: React.ReactNode; tone?: 'success' | 'danger' }) {
  return (
    <Alert status={tone} className="notice">
      <Alert.Indicator>{tone === 'danger' ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}</Alert.Indicator>
      <Alert.Content><Alert.Description>{children}</Alert.Description></Alert.Content>
    </Alert>
  )
}

function FooterNote() {
  return (
    <footer className="footer-note">
      <span>Qadam помогает сравнивать кандидатов по выполненной работе.</span>
      <span>Финальное решение всегда принимает компания.</span>
    </footer>
  )
}

export default App
