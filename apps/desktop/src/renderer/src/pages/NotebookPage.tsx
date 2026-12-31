import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  FolderOpen,
  FolderPlus,
  MinusCircle,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2
} from 'lucide-react'
import type { ContextDoc, DecisionRow, ProjectRow, TaskRow } from '@agent-switch/core'
import {
  TASK_STATUSES,
  USER_MEMORY_CATEGORIES,
  type ContextType,
  type TaskStatus,
  type UserMemoryCategory
} from '@agent-switch/shared'
import { api, ApiError, type DiscoveredWorkspace, type UserMemoryRow } from '../lib/api'
import { normalizeDirKey } from '../lib/grouping'
import {
  formatRelativeTime,
  friendlyError,
  USER_MEMORY_CATEGORY_LABELS,
  USER_MEMORY_PRESETS
} from '../lib/labels'
import type { ToastTone } from '../App'

export type NotebookTab = 'notes' | 'tasks' | 'habits' | 'folders'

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
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const effectiveTab: NotebookTab =
    !active && (tab === 'notes' || tab === 'tasks') ? 'folders' : tab
  const flushRef = useRef<(() => Promise<void>) | null>(null)

  const switchTab = (next: NotebookTab): void => {
    if (next === effectiveTab) return
    void (async () => {
      if (flushRef.current) await flushRef.current()
      onTabChange(next)
    })()
  }

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col px-8 py-7">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">项目笔记</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {effectiveTab === 'habits'
              ? '写一次你的个人习惯，之后换任何 AI 接着聊都会自动带上。'
              : active
                ? `「${active.name}」的说明、待办和定下的规矩，所有 AI 会自动读到。`
                : '先添加一个本地项目文件夹，或者先设置你的全局习惯。'}
          </p>
        </div>

        <div className="flex rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs">
          <TabBtn
            active={effectiveTab === 'notes'}
            disabled={!active}
            onClick={() => switchTab('notes')}
            label="简介与进度"
          />
          <TabBtn
            active={effectiveTab === 'tasks'}
            disabled={!active}
            onClick={() => switchTab('tasks')}
            label="待办清单"
          />
          <TabBtn
            active={effectiveTab === 'habits'}
            onClick={() => switchTab('habits')}
            label="全局习惯"
          />
          <TabBtn
            active={effectiveTab === 'folders'}
            onClick={() => switchTab('folders')}
            label={`文件夹管理 (${projects.length})`}
          />
        </div>
      </div>

      {effectiveTab === 'notes' && active && (
        <NotesPanel active={active} onToast={onToast} flushRef={flushRef} />
      )}
      {effectiveTab === 'tasks' && active && <TasksPanel active={active} onToast={onToast} />}
      {effectiveTab === 'habits' && <HabitsPanel onToast={onToast} />}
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
      className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40 ${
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
  onToast,
  flushRef
}: {
  active: ProjectRow
  onToast: (msg: string, tone?: ToastTone) => void
  flushRef: React.MutableRefObject<(() => Promise<void>) | null>
}): React.ReactElement {
  const [docType, setDocType] = useState<ContextType>('overview')
  const [doc, setDoc] = useState<ContextDoc | null>(null)
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedFlag, setSavedFlag] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [decisions, setDecisions] = useState<DecisionRow[]>([])
  const [showSuperseded, setShowSuperseded] = useState(false)
  const [decTitle, setDecTitle] = useState('')
  const [decSummary, setDecSummary] = useState('')
  const [error, setError] = useState<string | null>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const stateRef = useRef({ projectId: active.id, docType, doc, content, conflict })
  useEffect(() => {
    stateRef.current = { projectId: active.id, docType, doc, content, conflict }
  }, [active.id, docType, doc, content, conflict])

  const performSave = useCallback(
    async (opts: { force?: boolean; silent?: boolean } = {}): Promise<void> => {
      const { projectId, docType: type, doc: curDoc, content: curContent } = stateRef.current
      if (!curDoc) return
      if (!opts.force && curContent === curDoc.content) return
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      setSaving(true)
      setError(null)
      try {
        const next = await api.context.save({
          projectId,
          type,
          content: curContent,
          expectedVersion: opts.force ? undefined : curDoc.version,
          force: opts.force
        })
        if (stateRef.current.projectId === projectId && stateRef.current.docType === type) {
          setDoc(next)
          setConflict(false)
          setSavedFlag(true)
        }
        if (!opts.silent) onToast('已保存。')
      } catch (e) {
        if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
          setConflict(true)
          setError(null)
        } else {
          setError(friendlyError(e))
        }
      } finally {
        setSaving(false)
      }
    },
    [onToast]
  )

  // Expose flush callback so switching tabs saves any dirty edits first
  useEffect(() => {
    flushRef.current = async () => {
      const { doc: curDoc, content: curContent, conflict: hasConflict } = stateRef.current
      if (curDoc && curContent !== curDoc.content && !hasConflict) {
        await performSave({ silent: true })
      }
    }
    return () => {
      flushRef.current = null
    }
  }, [flushRef, performSave])

  const loadDecisions = useCallback(
    async (projectId: string, includeSuperseded: boolean): Promise<DecisionRow[]> => {
      return api.decisions.list(projectId, { includeSuperseded })
    },
    []
  )

  const load = useCallback(async (): Promise<void> => {
    try {
      const [d, list] = await Promise.all([
        api.context.get(active.id, docType),
        loadDecisions(active.id, showSuperseded)
      ])
      setDoc(d)
      setContent(d.content)
      setDecisions(list)
      setConflict(false)
      setSavedFlag(false)
      setError(null)
    } catch (e) {
      setError(friendlyError(e))
    }
  }, [active.id, docType, loadDecisions, showSuperseded])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const d = await api.context.get(active.id, docType)
        if (cancelled) return
        setDoc(d)
        setContent(d.content)
        setConflict(false)
        setSavedFlag(false)
        setError(null)
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      }
    })()
    return () => {
      cancelled = true
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
    }
  }, [active.id, docType])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await loadDecisions(active.id, showSuperseded)
        if (!cancelled) setDecisions(list)
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active.id, showSuperseded, loadDecisions])

  const dirty = doc !== null && content !== doc.content
  const currentMeta = DOC_TABS.find((t) => t.id === docType) ?? DOC_TABS[0]

  // 1.2s debounced auto-save when dirty and no conflict
  useEffect(() => {
    if (!dirty || conflict || !doc) return
    autoSaveTimerRef.current = setTimeout(() => {
      void performSave({ silent: true })
    }, 1200)
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
    }
  }, [dirty, conflict, doc, content, performSave])

  // Ctrl+S / Cmd+S immediate save
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void performSave({ force: false })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [performSave])

  const switchDocType = async (nextType: ContextType): Promise<void> => {
    if (nextType === docType) return
    if (doc && content !== doc.content && !conflict) {
      await performSave({ silent: true })
    }
    setDocType(nextType)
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
      setDecisions(await loadDecisions(active.id, showSuperseded))
      onToast('已记下这条决定。')
    } catch (err) {
      setError(friendlyError(err))
    }
  }

  const toggleDecisionStatus = async (d: DecisionRow): Promise<void> => {
    const nextStatus: 'active' | 'superseded' = d.status === 'superseded' ? 'active' : 'superseded'
    try {
      await api.decisions.updateStatus({
        projectId: active.id,
        id: d.id,
        status: nextStatus
      })
      setDecisions(await loadDecisions(active.id, showSuperseded))
      onToast(nextStatus === 'superseded' ? '已标为已过时。' : '已恢复生效。')
    } catch (err) {
      onToast(friendlyError(err), 'error')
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
                onClick={() => void switchDocType(t.id)}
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

        {conflict && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-2.5 text-xs text-[var(--warning)]">
            <div className="flex items-center gap-2 font-medium">
              <CircleAlert className="h-4 w-4 shrink-0" />
              <span>这份笔记刚刚在别处被修改过，请选择保留哪个版本：</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                onClick={() => void performSave({ force: true })}
                className="cursor-pointer rounded-lg bg-[var(--warning)] px-3 py-1 text-xs font-medium text-white hover:opacity-90"
              >
                保留我的并覆盖
              </button>
              <button
                onClick={() => void load()}
                className="cursor-pointer rounded-lg border border-[var(--warning)]/40 bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                载入最新版本
              </button>
            </div>
          </div>
        )}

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

        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => void performSave({ force: false })}
            disabled={(!dirty && !conflict) || saving}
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
            {saving
              ? '正在自动保存…'
              : savedFlag
                ? '已保存'
                : dirty
                  ? '有未保存的改动（稍后自动保存）'
                  : 'Ctrl+S 随时保存'}
          </span>
        </div>
      </div>

      {/* Plain-language decisions list with lifecycle */}
      <div
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">定下的决定</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              记录那些不想反复纠结的重要选择，换别的 AI 也会照着来。
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={showSuperseded}
              onChange={(e) => setShowSuperseded(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            显示已过时
          </label>
        </div>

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
          {decisions.map((d) => {
            const superseded = d.status === 'superseded'
            return (
              <div
                key={d.id}
                className={`flex items-start justify-between gap-3 rounded-xl px-3.5 py-2.5 ${
                  superseded ? 'bg-[var(--bg-subtle)]/60 opacity-75' : 'bg-[var(--bg-canvas)]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-sm font-medium ${
                        superseded
                          ? 'text-[var(--text-muted)] line-through'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {d.title}
                    </span>
                    {superseded && (
                      <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        已过时
                      </span>
                    )}
                  </div>
                  {d.summary && (
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{d.summary}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {formatRelativeTime(d.decidedAt)}
                  </span>
                  <button
                    onClick={() => void toggleDecisionStatus(d)}
                    className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    {superseded ? '恢复生效' : '标为已过时'}
                  </button>
                </div>
              </div>
            )
          })}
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
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [title, setTitle] = useState('')
  const [closedOpen, setClosedOpen] = useState<boolean | null>(null)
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
      if (status === 'done' || status === 'cancelled') {
        setClosedOpen(true)
      }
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
  const showClosedSection = closedOpen ?? open.length === 0

  const renderTask = (t: TaskRow): React.ReactElement => {
    const isDone = t.status === 'done'
    const isCancelled = t.status === 'cancelled'
    const isClosed = isDone || isCancelled
    return (
      <div
        key={t.id}
        className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
          isCancelled
            ? 'border-[var(--border)] bg-[var(--bg-subtle)]/55 opacity-75'
            : 'border-[var(--border)] bg-[var(--bg-surface)]'
        }`}
        style={!isCancelled ? { boxShadow: 'var(--shadow-card)' } : undefined}
      >
        <button
          onClick={() => void updateStatus(t, isClosed ? 'todo' : 'done')}
          aria-label={isClosed ? '标为未完成' : '标为已完成'}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        >
          {isDone ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--accent)]" />
          ) : isCancelled ? (
            <MinusCircle className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <Circle className="h-5 w-5 shrink-0 text-[var(--border-strong)] transition-colors hover:text-[var(--accent)]" />
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`truncate text-sm ${
                  isClosed
                    ? 'text-[var(--text-muted)] line-through'
                    : 'font-medium text-[var(--text-primary)]'
                }`}
              >
                {t.title}
              </span>
              {isCancelled && (
                <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                  已取消
                </span>
              )}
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
  }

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
        {open.map(renderTask)}

        {closed.length > 0 && (
          <div className="pt-2">
            <button
              onClick={() => setClosedOpen(!showClosedSection)}
              className="mb-2 flex cursor-pointer items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
            >
              {showClosedSection ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              已完成 / 已取消 ({closed.length})
            </button>
            {showClosedSection && <div className="space-y-2">{closed.map(renderTask)}</div>}
          </div>
        )}

        {tasks.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-10 text-center text-sm text-[var(--text-muted)]">
            还没有待办事项，先在上面记一条吧。
          </div>
        )}
      </div>
    </div>
  )
}

function HabitsPanel({
  onToast
}: {
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const [items, setItems] = useState<UserMemoryRow[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [category, setCategory] = useState<UserMemoryCategory>('communication')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setItems(await api.userMemory.list())
      setError(null)
    } catch (e) {
      setError(friendlyError(e))
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await api.userMemory.list()
        if (!cancelled) {
          setItems(list)
          setError(null)
        }
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const resetForm = (): void => {
    setEditingId(null)
    setTitle('')
    setContent('')
    setCategory('communication')
  }

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!content.trim()) return
    setBusy(true)
    setError(null)
    try {
      await api.userMemory.save({
        id: editingId ?? undefined,
        category,
        title: title.trim() || undefined,
        content: content.trim(),
        enabled: true
      })
      resetForm()
      await refresh()
      onToast(editingId ? '习惯已更新。' : '已添加一条全局习惯。')
    } catch (err) {
      setError(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  const addPreset = async (preset: (typeof USER_MEMORY_PRESETS)[number]): Promise<void> => {
    if (items.some((it) => it.title === preset.title || it.content === preset.content)) {
      onToast('这条习惯已经加过了。')
      return
    }
    setBusy(true)
    try {
      await api.userMemory.save({
        category: preset.category,
        title: preset.title,
        content: preset.content,
        enabled: true
      })
      await refresh()
      onToast(`已添加「${preset.title}」。`)
    } catch (err) {
      onToast(friendlyError(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const toggleEnabled = async (it: UserMemoryRow): Promise<void> => {
    try {
      await api.userMemory.save({
        id: it.id,
        category: it.category,
        key: it.key ?? undefined,
        title: it.title ?? undefined,
        content: it.content,
        enabled: !it.enabled
      })
      await refresh()
      onToast(it.enabled ? '已暂时关闭这条习惯。' : '已重新开启这条习惯。')
    } catch (err) {
      onToast(friendlyError(err), 'error')
    }
  }

  const remove = async (id: string): Promise<void> => {
    try {
      await api.userMemory.delete(id)
      setConfirmDeleteId(null)
      if (editingId === id) resetForm()
      await refresh()
      onToast('已删除这条习惯。')
    } catch (err) {
      onToast(friendlyError(err), 'error')
    }
  }

  const startEdit = (it: UserMemoryRow): void => {
    setEditingId(it.id)
    setCategory(it.category)
    setTitle(it.title ?? '')
    setContent(it.content)
  }

  const enabledCount = items.filter((i) => i.enabled).length

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-auto pb-6">
      <div className="flex items-start gap-3 rounded-2xl border border-[var(--accent)]/25 bg-[var(--accent-soft)]/45 px-4 py-3 text-xs text-[var(--accent)]">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <div className="font-medium">开启后，每次给任何 AI 接着聊都会自动带上你的习惯</div>
          <div className="mt-0.5 text-[var(--text-secondary)]">
            当前已开启 <span className="font-semibold tabular-nums">{enabledCount}</span> /{' '}
            <span className="tabular-nums">{items.length}</span> 条，所有项目通用。
          </div>
        </div>
      </div>

      {/* Quick presets */}
      <div
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="mb-2.5 text-xs font-semibold text-[var(--text-primary)]">
          一键添加常用习惯
        </div>
        <div className="flex flex-wrap gap-2">
          {USER_MEMORY_PRESETS.map((preset) => {
            const added = items.some(
              (it) => it.title === preset.title || it.content === preset.content
            )
            return (
              <button
                key={preset.title}
                disabled={busy || added}
                onClick={() => void addPreset(preset)}
                className={`flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-default ${
                  added
                    ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)] opacity-80'
                    : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/40 hover:text-[var(--accent)]'
                }`}
              >
                {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                {preset.title}
              </button>
            )
          })}
        </div>
      </div>

      {/* Add / Edit form */}
      <form
        onSubmit={submit}
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            {editingId ? '编辑这条习惯' : '自定义一条习惯'}
          </div>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="cursor-pointer text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              取消编辑
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as UserMemoryCategory)}
            className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            {USER_MEMORY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {USER_MEMORY_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="简短标题（可选）"
            className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] sm:col-span-2"
          />
        </div>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
          placeholder="例如：写说明时用通俗中文，改完帮我列一下改了哪些文件…"
          className="mt-3 w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />
        {error && <div className="mt-2 text-xs text-[var(--danger)]">{error}</div>}
        <button
          type="submit"
          disabled={busy || !content.trim()}
          className="mt-3 flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
        >
          {editingId ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {busy ? '保存中…' : editingId ? '保存修改' : '添加习惯'}
        </button>
      </form>

      {/* Saved habits list */}
      <div className="space-y-2">
        {items.map((it) => {
          const confirming = confirmDeleteId === it.id
          return (
            <div
              key={it.id}
              className={`rounded-2xl border p-4 transition-colors ${
                it.enabled
                  ? 'border-[var(--border)] bg-[var(--bg-surface)]'
                  : 'border-[var(--border)] bg-[var(--bg-subtle)]/50 opacity-75'
              }`}
              style={it.enabled ? { boxShadow: 'var(--shadow-card)' } : undefined}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                      {USER_MEMORY_CATEGORY_LABELS[it.category]}
                    </span>
                    {it.title && (
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {it.title}
                      </span>
                    )}
                    {!it.enabled && (
                      <span className="text-[11px] text-[var(--text-muted)]">已关闭</span>
                    )}
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {it.content}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    role="switch"
                    aria-checked={it.enabled}
                    aria-label={it.enabled ? '关闭这条习惯' : '开启这条习惯'}
                    onClick={() => void toggleEnabled(it)}
                    className={`relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
                      it.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                        it.enabled ? 'left-[18px]' : 'left-0.5'
                      }`}
                    />
                  </button>
                  <button
                    onClick={() => startEdit(it)}
                    aria-label="编辑"
                    className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  {confirming ? (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => void remove(it.id)}
                        className="cursor-pointer rounded-lg bg-[var(--danger)] px-2 py-1 text-[11px] font-medium text-white"
                      >
                        确认删除
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="cursor-pointer rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteId(it.id)}
                      aria-label="删除"
                      className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )
        })}

        {items.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center text-sm text-[var(--text-muted)]">
            还没有添加全局习惯，点上方常用习惯可以一键加上。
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
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const [name, setName] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [discovered, setDiscovered] = useState<DiscoveredWorkspace[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await api.conv.discoverWorkspaces(12)
        if (!cancelled) setDiscovered(list)
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const existingRoots = useMemo(() => {
    const s = new Set<string>()
    for (const p of projects) s.add(normalizeDirKey(p.rootPath))
    return s
  }, [projects])

  const suggestions = useMemo(() => {
    return discovered.filter((d) => !existingRoots.has(normalizeDirKey(d.path)))
  }, [discovered, existingRoots])

  const pick = async (): Promise<void> => {
    const dir = await api.dialog.pickDirectory()
    if (dir) {
      setRootPath(dir)
      if (!name) setName(dir.split(/[\\/]/).pop() || '')
    }
  }

  const addFolder = async (folderName: string, folderPath: string): Promise<void> => {
    if (!folderName.trim() || !folderPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const p = await api.projects.create({ name: folderName.trim(), rootPath: folderPath.trim() })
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

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    await addFolder(name, rootPath)
  }

  const remove = async (p: ProjectRow): Promise<void> => {
    try {
      await api.projects.remove(p.id)
      setConfirmRemoveId(null)
      onChanged()
      onToast(`已移除「${p.name}」（不会删除电脑里的任何文件）。`)
    } catch (err) {
      onToast(friendlyError(err), 'error')
    }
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

      {/* Auto-discovered recent folders */}
      {suggestions.length > 0 && (
        <div
          className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
          style={{ boxShadow: 'var(--shadow-card)' }}
        >
          <div className="mb-1 text-sm font-semibold text-[var(--text-primary)]">
            发现最近用过的文件夹
          </div>
          <p className="mb-3 text-xs text-[var(--text-muted)]">
            从你的聊天记录里自动找到的，点一下就能加到项目列表。
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {suggestions.slice(0, 6).map((ws) => (
              <div
                key={ws.path}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                    {ws.name}
                  </div>
                  <div
                    className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]"
                    title={ws.path}
                  >
                    {ws.count} 条聊天
                    {ws.lastUpdatedAt ? ` · ${formatRelativeTime(ws.lastUpdatedAt)}` : ''}
                  </div>
                </div>
                <button
                  disabled={busy}
                  onClick={() => void addFolder(ws.name, ws.path)}
                  className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" />
                  添加
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        {projects.map((p) => {
          const isActive = p.id === activeId
          const confirming = confirmRemoveId === p.id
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
                {!isActive && !confirming && (
                  <button
                    onClick={() => onSelect(p.id)}
                    className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    切换到这里
                  </button>
                )}
                {confirming ? (
                  <div className="flex items-center gap-1.5">
                    <span className="hidden text-[11px] text-[var(--text-muted)] sm:inline">
                      不删本地文件
                    </span>
                    <button
                      onClick={() => void remove(p)}
                      className="cursor-pointer rounded-lg bg-[var(--danger)] px-2.5 py-1 text-xs font-medium text-white"
                    >
                      确认移除
                    </button>
                    <button
                      onClick={() => setConfirmRemoveId(null)}
                      className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmRemoveId(p.id)}
                    aria-label="移除"
                    className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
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
