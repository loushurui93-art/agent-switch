import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  CheckCircle2,
  Circle,
  FolderOpen,
  FolderPlus,
  Plus,
  RotateCcw,
  Save,
  Trash2
} from 'lucide-react'
import type { ContextDoc, DecisionRow, ProjectRow, TaskRow } from '@cross-agent-sync/core'
import { TASK_STATUSES, type ContextType, type TaskStatus } from '@cross-agent-sync/shared'
import { api, ApiError } from '../lib/api'
import { formatRelativeTime, friendlyError } from '../lib/labels'

export type NotebookTab = 'notes' | 'tasks' | 'folders'

const DOC_TABS: Array<{ id: ContextType; label: string; hint: string }> = [
  { id: 'overview', label: '项目简介', hint: '一句话说明这是个什么项目、用起来要注意什么' },
  { id: 'development-state', label: '当前做到哪', hint: '最近刚完成了什么、接下来打算做什么' },
  { id: 'architecture', label: '结构说明', hint: '主要文件夹或模块各负责什么' },
  { id: 'rules', label: '编写习惯', hint: '你希望 AI 遵守的习惯（比如用中文注释、风格简洁）' }
]

const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  blocked: '卡住了',
  done: '已完成',
  cancelled: '已取消'
}

export default function NotebookPage({
  active,
  projects,
  activeId,
  tab,
  onTabChange,
  onChanged,
  onSelect,
  onToast
}: {
  active: ProjectRow | null
  projects: ProjectRow[]
  activeId: string | null
  tab: NotebookTab
  onTabChange: (t: NotebookTab) => void
  onChanged: () => void
  onSelect: (id: string) => void
  onToast: (msg: string) => void
}): React.ReactElement {
  const effectiveTab: NotebookTab = !active ? 'folders' : tab

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col px-8 py-7">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">项目笔记</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {active
              ? `「${active.name}」的说明、待办和定下的规矩，所有 AI 会自动读到。`
              : '先添加一个本地项目文件夹，就能开始整理笔记。'}
          </p>
        </div>

        <div className="flex rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs">
          <TabBtn
            active={effectiveTab === 'notes'}
            disabled={!active}
            onClick={() => onTabChange('notes')}
            label="简介与进度"
          />
          <TabBtn
            active={effectiveTab === 'tasks'}
            disabled={!active}
            onClick={() => onTabChange('tasks')}
            label="待办清单"
          />
          <TabBtn
            active={effectiveTab === 'folders'}
            onClick={() => onTabChange('folders')}
            label={`文件夹管理 (${projects.length})`}
          />
        </div>
      </div>

      {effectiveTab === 'notes' && active && <NotesPanel active={active} onToast={onToast} />}
      {effectiveTab === 'tasks' && active && <TasksPanel active={active} onToast={onToast} />}
      {effectiveTab === 'folders' && (
        <FoldersPanel
          projects={projects}
          activeId={activeId}
          onChanged={onChanged}
          onSelect={(id) => {
            onSelect(id)
            onTabChange('notes')
          }}
          onToast={onToast}
        />
      )}
    </div>
  )
}

function TabBtn({
  active,
  disabled,
  onClick,
  label
}: {
  active: boolean
  disabled?: boolean
  onClick: () => void
  label: string
}): React.ReactElement {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className={`cursor-pointer rounded-lg px-3.5 py-1.5 transition-colors disabled:opacity-40 ${
        active
          ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      }`}
    >
      {label}
    </button>
  )
}

function NotesPanel({
  active,
  onToast
}: {
  active: ProjectRow
  onToast: (msg: string) => void
}): React.ReactElement {
  const [docType, setDocType] = useState<ContextType>('overview')
  const [doc, setDoc] = useState<ContextDoc | null>(null)
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedFlag, setSavedFlag] = useState(false)
  const [decisions, setDecisions] = useState<DecisionRow[]>([])
  const [decTitle, setDecTitle] = useState('')
  const [decSummary, setDecSummary] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      const [d, list] = await Promise.all([
        api.context.get(active.id, docType),
        api.decisions.list(active.id)
      ])
      setDoc(d)
      setContent(d.content)
      setDecisions(list)
      setSavedFlag(false)
      setError(null)
    } catch (e) {
      setError(friendlyError(e))
    }
  }, [active.id, docType])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [d, list] = await Promise.all([
          api.context.get(active.id, docType),
          api.decisions.list(active.id)
        ])
        if (cancelled) return
        setDoc(d)
        setContent(d.content)
        setDecisions(list)
        setSavedFlag(false)
        setError(null)
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active.id, docType])

  const dirty = doc !== null && content !== doc.content
  const currentMeta = DOC_TABS.find((t) => t.id === docType) ?? DOC_TABS[0]

  const save = async (): Promise<void> => {
    if (!doc) return
    setSaving(true)
    setError(null)
    try {
      const next = await api.context.save({
        projectId: active.id,
        type: docType,
        content,
        expectedVersion: doc.version
      })
      setDoc(next)
      setSavedFlag(true)
      onToast('已保存。')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
        setError('这份笔记刚在别处被改动过，点一下「重新载入」再编辑吧。')
      } else {
        setError(friendlyError(e))
      }
    } finally {
      setSaving(false)
    }
  }

  const addDecision = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!decTitle.trim()) return
    try {
      await api.decisions.create({
        projectId: active.id,
        title: decTitle.trim(),
        summary: decSummary.trim() || undefined
      })
      setDecTitle('')
      setDecSummary('')
      setDecisions(await api.decisions.list(active.id))
      onToast('已记下这条决定。')
    } catch (err) {
      setError(friendlyError(err))
    }
  }

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-auto pb-6">
      <div
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {DOC_TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setDocType(t.id)}
                className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  docType === t.id
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="text-xs text-[var(--text-muted)]">{currentMeta.hint}</span>
        </div>

        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value)
            setSavedFlag(false)
          }}
          spellCheck={false}
          rows={11}
          placeholder={`在这里写下${currentMeta.label}…`}
          className="w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] p-4 text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />

        {error && <div className="mt-2 text-xs text-[var(--danger)]">{error}</div>}

        <div className="mt-3 flex items-center gap-2.5">
          <button
            onClick={() => void save()}
            disabled={!dirty || saving}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存'}
          </button>
          <button
            onClick={() => void load()}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重新载入
          </button>
          <span className="text-xs text-[var(--text-muted)]">
            {savedFlag && '已保存'}
            {!savedFlag && dirty && '有未保存的改动'}
          </span>
        </div>
      </div>

      {/* Plain-language decisions list */}
      <div
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">定下的决定</h2>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          记录那些不想反复纠结的重要选择，换别的 AI 也会照着来。
        </p>

        <form onSubmit={addDecision} className="mt-3 flex flex-wrap gap-2">
          <input
            value={decTitle}
            onChange={(e) => setDecTitle(e.target.value)}
            placeholder="例如：界面默认用温润浅色"
            className="min-w-[180px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
          <input
            value={decSummary}
            onChange={(e) => setDecSummary(e.target.value)}
            placeholder="简单补一句原因（可选）"
            className="min-w-[180px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!decTitle.trim()}
            className="flex cursor-pointer items-center gap-1 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            记下来
          </button>
        </form>

        <div className="mt-3 space-y-2">
          {decisions.map((d) => (
            <div
              key={d.id}
              className="flex items-start justify-between gap-3 rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--text-primary)]">{d.title}</div>
                {d.summary && (
                  <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{d.summary}</div>
                )}
              </div>
              <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                {formatRelativeTime(d.decidedAt)}
              </span>
            </div>
          ))}
          {decisions.length === 0 && (
            <div className="rounded-xl border border-dashed border-[var(--border)] py-4 text-center text-xs text-[var(--text-muted)]">
              还没有记下过决定。
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function TasksPanel({
  active,
  onToast
}: {
  active: ProjectRow
  onToast: (msg: string) => void
}): React.ReactElement {
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setTasks(await api.tasks.list(active.id))
      setError(null)
    } catch (e) {
      setError(friendlyError(e))
    }
  }, [active.id])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await api.tasks.list(active.id)
        if (!cancelled) {
          setTasks(list)
          setError(null)
        }
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active.id])

  const add = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!title.trim()) return
    try {
      await api.tasks.create({ projectId: active.id, title: title.trim() })
      setTitle('')
      await refresh()
      onToast('已加入待办清单。')
    } catch (err) {
      setError(friendlyError(err))
    }
  }

  const updateStatus = async (t: TaskRow, status: TaskStatus): Promise<void> => {
    try {
      await api.tasks.update({
        projectId: active.id,
        taskId: t.id,
        status,
        expectedVersion: t.version
      })
      await refresh()
    } catch (err) {
      setError(friendlyError(err))
      await refresh()
    }
  }

  const open = tasks.filter(
    (t) => t.status === 'todo' || t.status === 'in_progress' || t.status === 'blocked'
  )
  const closed = tasks.filter((t) => t.status === 'done' || t.status === 'cancelled')

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-6">
      <form onSubmit={add} className="mb-4 flex gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="写下接下来要做的事…"
          className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-4 w-4" />
          添加
        </button>
      </form>

      {error && <div className="mb-3 text-xs text-[var(--danger)]">{error}</div>}

      <div className="space-y-2">
        {[...open, ...closed].map((t) => {
          const isDone = t.status === 'done'
          return (
            <div
              key={t.id}
              className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3"
              style={{ boxShadow: 'var(--shadow-card)' }}
            >
              <button
                onClick={() => void updateStatus(t, isDone ? 'todo' : 'done')}
                aria-label={isDone ? '标为未完成' : '标为已完成'}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
              >
                {isDone ? (
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--accent)]" />
                ) : (
                  <Circle className="h-5 w-5 shrink-0 text-[var(--border-strong)] transition-colors hover:text-[var(--accent)]" />
                )}
                <div className="min-w-0">
                  <div
                    className={`truncate text-sm ${
                      isDone
                        ? 'text-[var(--text-muted)] line-through'
                        : 'font-medium text-[var(--text-primary)]'
                    }`}
                  >
                    {t.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    更新于 {formatRelativeTime(t.updatedAt)}
                  </div>
                </div>
              </button>
              <select
                value={t.status}
                onChange={(e) => void updateStatus(t, e.target.value as TaskStatus)}
                className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
              >
                {TASK_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
          )
        })}

        {tasks.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-10 text-center text-sm text-[var(--text-muted)]">
            还没有待办事项，先在上面记一条吧。
          </div>
        )}
      </div>
    </div>
  )
}

function FoldersPanel({
  projects,
  activeId,
  onChanged,
  onSelect,
  onToast
}: {
  projects: ProjectRow[]
  activeId: string | null
  onChanged: () => void
  onSelect: (id: string) => void
  onToast: (msg: string) => void
}): React.ReactElement {
  const [name, setName] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pick = async (): Promise<void> => {
    const dir = await api.dialog.pickDirectory()
    if (dir) {
      setRootPath(dir)
      if (!name) setName(dir.split(/[\\/]/).pop() || '')
    }
  }

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!name.trim() || !rootPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const p = await api.projects.create({ name: name.trim(), rootPath: rootPath.trim() })
      setName('')
      setRootPath('')
      onChanged()
      onSelect(p.id)
      onToast(`已添加「${p.name}」。`)
    } catch (err) {
      setError(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (p: ProjectRow): Promise<void> => {
    if (!window.confirm(`从列表里移除「${p.name}」？（放心，不会删除电脑里的任何文件）`)) return
    await api.projects.remove(p.id)
    onChanged()
    onToast(`已移除「${p.name}」。`)
  }

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-auto pb-6">
      <form
        onSubmit={submit}
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <FolderPlus className="h-4 w-4 text-[var(--accent)]" />
          添加一个项目文件夹
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="项目名称"
            className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
          <div className="flex gap-2">
            <input
              value={rootPath}
              onChange={(e) => setRootPath(e.target.value)}
              placeholder="文件夹位置"
              className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => void pick()}
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              选择
            </button>
          </div>
        </div>
        {error && <div className="mt-2.5 text-xs text-[var(--danger)]">{error}</div>}
        <button
          type="submit"
          disabled={busy || !name.trim() || !rootPath.trim()}
          className="mt-3.5 cursor-pointer rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
        >
          {busy ? '添加中…' : '添加文件夹'}
        </button>
      </form>

      <div className="space-y-2">
        {projects.map((p) => {
          const isActive = p.id === activeId
          return (
            <div
              key={p.id}
              className={`flex items-center justify-between gap-4 rounded-2xl border p-4 transition-colors ${
                isActive
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35'
                  : 'border-[var(--border)] bg-[var(--bg-surface)]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                  <span>{p.name}</span>
                  {isActive && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                      <Check className="h-3 w-3" />
                      当前使用
                    </span>
                  )}
                </div>
                <div
                  className="mt-0.5 truncate text-xs text-[var(--text-muted)]"
                  title={p.rootPath}
                >
                  {p.rootPath}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!isActive && (
                  <button
                    onClick={() => onSelect(p.id)}
                    className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    切换到这里
                  </button>
                )}
                <button
                  onClick={() => void remove(p)}
                  aria-label="移除"
                  className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          )
        })}
        {projects.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center text-sm text-[var(--text-muted)]">
            还没有添加任何文件夹。
          </div>
        )}
      </div>
    </div>
  )
}
