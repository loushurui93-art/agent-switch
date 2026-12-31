import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  Search,
  Sparkles,
  X
} from 'lucide-react'
import type { ProjectRow, WorkBriefing } from '@agent-switch/core'
import { GLOBAL_PROJECT_ID } from '@agent-switch/shared'
import {
  api,
  type ConvProgress,
  type ConversationRow,
  type MessageRow,
  type ResumePackResult,
  type SearchHit
} from '../lib/api'
import {
  buildSearchResults,
  conversationMatchesProject,
  groupConversationsByProject,
  resolveConversationProjectMeta,
  sortConversationsByLatest,
  type ConversationProjectMeta,
  type SearchConversationItem
} from '../lib/grouping'
import {
  AGENT_ORDER,
  agentLabel,
  agentVisual,
  formatRelativeTime,
  friendlyError
} from '../lib/labels'
import type { ToastTone } from '../App'
import MarkdownView from '../components/MarkdownView'

const VIEW_MODE_KEY = 'as.relayViewMode'
const COLLAPSED_GROUPS_KEY = 'as.collapsedProjectGroups'
const GROUP_PREVIEW_LIMIT = 6

function loadCollapsedGroups(): Record<string, boolean> {
  try {
    let raw = localStorage.getItem(COLLAPSED_GROUPS_KEY)
    if (!raw) {
      raw = localStorage.getItem('cas.collapsedProjectGroups')
      if (raw) localStorage.setItem(COLLAPSED_GROUPS_KEY, raw)
    }
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

export default function RelayPage({
  active,
  projects,
  onToast,
  onOpenNotebook
}: {
  active: ProjectRow | null
  projects: ProjectRow[]
  onToast: (msg: string, tone?: ToastTone) => void
  onOpenNotebook?: (projectId: string) => void
}): React.ReactElement {
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [viewMode, setViewMode] = useState<'project' | 'time'>(() => {
    const cur = localStorage.getItem(VIEW_MODE_KEY)
    if (cur === 'time' || cur === 'project') return cur
    const old = localStorage.getItem('cas.relayViewMode')
    if (old === 'time' || old === 'project') {
      localStorage.setItem(VIEW_MODE_KEY, old)
      return old
    }
    return 'project'
  })
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() =>
    loadCollapsedGroups()
  )
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({})
  const [allRows, setAllRows] = useState<ConversationRow[]>([])
  const [briefing, setBriefing] = useState<WorkBriefing | null>(null)
  const [busy, setBusy] = useState(false)
  const [quickRelayBusy, setQuickRelayBusy] = useState(false)
  const [open, setOpen] = useState<{
    conv: ConversationRow
    messages: MessageRow[]
    loaded: boolean
  } | null>(null)
  const [expandTools, setExpandTools] = useState(false)
  const [resumePreview, setResumePreview] = useState<ResumePackResult | null>(null)
  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState<string>('all')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [progress, setProgress] = useState<ConvProgress | null>(null)
  const [copyingId, setCopyingId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [briefingCopied, setBriefingCopied] = useState(false)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const briefingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastFocusRefreshRef = useRef(0)

  const effectiveScope: 'global' | 'project' = active && scope === 'project' ? 'project' : 'global'

  const projectNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of projects) m.set(p.id, p.name)
    return m
  }, [projects])

  const markCopied = useCallback((id: string): void => {
    setCopiedId(id)
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = setTimeout(() => setCopiedId(null), 2000)
  }, [])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      if (briefingTimerRef.current) clearTimeout(briefingTimerRef.current)
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const [list, wsNames] = await Promise.all([
      api.conv.list({ limit: 300 }),
      api.conv.workspaceNames().catch(() => ({}))
    ])
    setAllRows(list)
    setWorkspaceNames(wsNames)
    if (active) {
      try {
        setBriefing(await api.conv.briefing(active.id))
      } catch {
        setBriefing(null)
      }
    } else {
      setBriefing(null)
    }
  }, [active])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [list, wsNames] = await Promise.all([
          api.conv.list({ limit: 300 }),
          api.conv.workspaceNames().catch(() => ({}))
        ])
        if (!cancelled) {
          setAllRows(list)
          setWorkspaceNames(wsNames)
        }
      } catch {
        /* ignore */
      }
      if (active) {
        try {
          const b = await api.conv.briefing(active.id)
          if (!cancelled) setBriefing(b)
        } catch {
          if (!cancelled) setBriefing(null)
        }
      } else if (!cancelled) {
        setBriefing(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active])

  // Throttled refresh on window focus
  useEffect(() => {
    const onFocus = (): void => {
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 3000) return
      lastFocusRefreshRef.current = now
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  useEffect(() => {
    const off = api.conv.onProgress((p) => {
      if (p.phase === 'done') {
        setProgress(null)
        setBusy(false)
        void refresh()
        return
      }
      setProgress(p)
      if (p.done !== undefined && p.total !== undefined && p.done >= p.total) {
        setProgress(null)
        void refresh()
      }
    })
    return off
  }, [refresh])

  // Live debounced search (220ms)
  useEffect(() => {
    const q = query.trim()
    const timer = setTimeout(
      () => {
        setSubmittedQuery(q)
        if (!q) setHits([])
      },
      q ? 220 : 0
    )
    return () => clearTimeout(timer)
  }, [query])

  // Keyboard shortcuts: Ctrl+K / / focuses search, Esc closes drawer or clears search
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      if (e.key === '/' && !inEditable && !open) {
        e.preventDefault()
        searchInputRef.current?.focus()
        return
      }
      if (e.key === 'Escape') {
        if (open) {
          setOpen(null)
          setResumePreview(null)
        } else if (query || submittedQuery) {
          setQuery('')
          setSubmittedQuery('')
          setHits([])
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, query, submittedQuery])

  // Scope-matched rows (includes BOTH projectId match AND cwd rootPath match!)
  const scopedRows = useMemo(() => {
    if (effectiveScope === 'project' && active) {
      return allRows.filter((c) => conversationMatchesProject(c, active))
    }
    return allRows
  }, [allRows, effectiveScope, active])

  // Count per AI tool within current scope
  const agentCounts = useMemo(() => {
    const counts: Record<string, number> = { all: scopedRows.length }
    for (const c of scopedRows) {
      counts[c.agentId] = (counts[c.agentId] ?? 0) + 1
    }
    return counts
  }, [scopedRows])

  const filteredRows = useMemo(() => {
    return sortConversationsByLatest(
      scopedRows.filter((c) => agentFilter === 'all' || c.agentId === agentFilter)
    )
  }, [scopedRows, agentFilter])

  const grouped = useMemo(() => {
    return groupConversationsByProject(filteredRows, projects, workspaceNames)
  }, [filteredRows, projects, workspaceNames])

  const setView = (next: 'project' | 'time'): void => {
    setViewMode(next)
    localStorage.setItem(VIEW_MODE_KEY, next)
  }

  const toggleGroup = (key: string): void => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next))
      return next
    })
  }

  const allGroupsCollapsed =
    grouped.groups.length > 0 && grouped.groups.every((g) => Boolean(collapsedGroups[g.key]))

  const toggleAllGroups = (): void => {
    const collapse = !allGroupsCollapsed
    setCollapsedGroups((prev) => {
      const next = { ...prev }
      for (const g of grouped.groups) next[g.key] = collapse
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next))
      return next
    })
  }

  const syncAll = async (): Promise<void> => {
    setBusy(true)
    try {
      const s = await api.conv.syncAll({ force: false, limit: 300 })
      if ('busy' in s) {
        onToast('正在后台整理记录，请稍等片刻。')
        return
      }
      const changed = s.imported + s.updated
      onToast(changed > 0 ? `已更新 ${changed} 条聊天记录。` : '所有聊天记录都已经是最新的。')
      await refresh()
    } catch (e) {
      onToast(friendlyError(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleHeaderQuickRelay = async (): Promise<void> => {
    setQuickRelayBusy(true)
    try {
      const res = await api.conv.quickRelay({
        projectId: active?.id,
        copyToClipboard: true
      })
      if (!res.copied) await api.clipboard.write(res.markdown)
      onToast(`已复制「${res.title || res.sourceLabel}」，直接粘贴给另一个 AI 即可接着聊。`)
    } catch (e) {
      onToast(friendlyError(e), 'error')
    } finally {
      setQuickRelayBusy(false)
    }
  }

  // Re-run content search whenever submittedQuery, agentFilter, or scope changes
  useEffect(() => {
    const q = submittedQuery.trim()
    if (!q) return
    let cancelled = false
    void (async () => {
      setSearching(true)
      try {
        // Fetch globally when in project scope so cwd-matched chats are also found!
        const res = await api.conv.search({
          query: q,
          agentId: agentFilter === 'all' ? undefined : agentFilter,
          dedupeByConversation: true,
          limit: 200
        })
        if (!cancelled) setHits(res)
      } catch {
        if (!cancelled) setHits([])
      } finally {
        if (!cancelled) setSearching(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [submittedQuery, agentFilter, effectiveScope, active])

  const scopedHits = useMemo(() => {
    if (effectiveScope === 'project' && active) {
      return hits.filter((h) => conversationMatchesProject(h, active))
    }
    return hits
  }, [hits, effectiveScope, active])

  const searchResult = useMemo(() => {
    const q = submittedQuery.trim()
    if (!q) return null
    return buildSearchResults({
      query: q,
      filteredRows,
      contentHits: scopedHits,
      agentFilter,
      projects,
      workspaceNames
    })
  }, [submittedQuery, filteredRows, scopedHits, agentFilter, projects, workspaceNames])

  const doSearch = (): void => {
    const q = query.trim()
    if (!q) {
      setSubmittedQuery('')
      setHits([])
      return
    }
    setSubmittedQuery(q)
  }

  const clearFilters = (): void => {
    setQuery('')
    setSubmittedQuery('')
    setHits([])
    setAgentFilter('all')
    setScope('global')
  }

  const copyConversationRelay = async (c: ConversationRow): Promise<void> => {
    setCopyingId(c.id)
    try {
      const pack = await api.conv.buildResumePack({
        conversationId: c.id,
        projectId: c.projectId !== GLOBAL_PROJECT_ID ? c.projectId : active?.id
      })
      await api.clipboard.write(pack.markdown)
      setResumePreview(pack)
      markCopied(c.id)
      onToast('已复制进度，直接粘贴给另一个 AI 即可接着聊。')
    } catch (e) {
      onToast(friendlyError(e), 'error')
    } finally {
      setCopyingId(null)
    }
  }

  const copyBriefing = async (): Promise<void> => {
    if (!briefing) return
    try {
      await api.clipboard.write(briefing.briefingMarkdown)
      setBriefingCopied(true)
      if (briefingTimerRef.current) clearTimeout(briefingTimerRef.current)
      briefingTimerRef.current = setTimeout(() => setBriefingCopied(false), 2000)
      onToast(`已复制「${briefing.project.name}」的当前进度，粘贴给任意 AI 即可继续。`)
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const openConversation = async (c: ConversationRow): Promise<void> => {
    setResumePreview(null)
    setOpen({ conv: c, messages: [], loaded: false })
    try {
      const messages = await api.conv.messages(c.id)
      setOpen((prev) =>
        prev && prev.conv.id === c.id ? { conv: prev.conv, messages, loaded: true } : prev
      )
    } catch (e) {
      setOpen((prev) => (prev && prev.conv.id === c.id ? { ...prev, loaded: true } : prev))
      onToast(friendlyError(e), 'error')
    }
  }

  const assignProject = async (conversationId: string, projectId: string): Promise<void> => {
    try {
      const updated = await api.conv.assignProject(conversationId, projectId)
      setOpen((prev) =>
        prev && prev.conv.id === conversationId ? { ...prev, conv: updated } : prev
      )
      await refresh()
      const targetName =
        projectId === GLOBAL_PROJECT_ID ? '未归类' : (projectNames.get(projectId) ?? '项目')
      onToast(`已归类到「${targetName}」。`)
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const saveProgressSummary = async (c: ConversationRow): Promise<void> => {
    const targetPid = c.projectId !== GLOBAL_PROJECT_ID ? c.projectId : active?.id
    if (!targetPid) {
      onToast('请先在上方给这条聊天选一个所属文件夹。', 'error')
      return
    }
    try {
      await api.conv.createHandoff({ conversationId: c.id, projectId: targetPid })
      await refresh()
      onToast('已记成进度小结，下次切换 AI 时会自动带上。')
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const lastAgentId =
    briefing?.fallbackHandoff?.sourceAgentId ?? briefing?.handoff?.fromAgentId ?? null
  const lastTime = briefing?.fallbackHandoff?.lastActivityAt ?? briefing?.handoff?.createdAt ?? null
  const lastExcerpt =
    briefing?.handoff && !briefing.fallbackHandoff
      ? briefing.handoff.summary
      : (briefing?.fallbackHandoff?.recentExcerpts.slice(-1)[0]?.content ??
        briefing?.handoff?.summary ??
        '')

  const renderGroupHeader = (
    g: {
      key: string
      name: string
      subtitle: string | null
      latestMs: number
      conversations: ConversationRow[]
    },
    collapsed: boolean,
    highlightQuery?: string
  ): React.ReactElement => {
    const managedProjectId = g.key.startsWith('proj:') ? g.key.slice(5) : null
    return (
      <div className="flex items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-[var(--bg-subtle)]/70">
        <button
          onClick={() => toggleGroup(g.key)}
          aria-expanded={!collapsed}
          title={g.subtitle ?? undefined}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          )}
          {collapsed ? (
            <Folder className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <FolderOpen className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
            {highlightQuery ? <HighlightText text={g.name} query={highlightQuery} /> : g.name}
          </span>
          <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
            {g.conversations.length}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {managedProjectId && onOpenNotebook && (
            <button
              onClick={() => onOpenNotebook(managedProjectId)}
              title={`打开「${g.name}」的项目笔记`}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
            >
              <BookOpen className="h-3 w-3" />+ 建项目笔记
            </button>
          )}
          {g.latestMs > 0 && (
            <span className="text-xs tabular-nums text-[var(--text-muted)]">
              {formatRelativeTime(new Date(g.latestMs).toISOString())}
            </span>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-4xl px-8 py-7">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">最近聊天</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            所有 AI 的聊天都在这里，点一下「接着聊」就能把进度带去别的工具。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleHeaderQuickRelay()}
            disabled={quickRelayBusy || allRows.length === 0}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {quickRelayBusy ? '复制中…' : '接着聊'}
          </button>
          <button
            onClick={() => void syncAll()}
            disabled={busy}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            {busy ? '正在刷新…' : '刷新记录'}
          </button>
        </div>
      </div>

      {/* Live "Last time you worked on this project" summary card */}
      {active && briefing && (
        <div
          className="mb-6 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
          style={{ boxShadow: 'var(--shadow-card)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--accent)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  上次做到哪
                </span>
                <span>·</span>
                <span className="font-medium text-[var(--text-primary)]">{active.name}</span>
                {lastAgentId && (
                  <>
                    <span>·</span>
                    <span>上次用 {agentLabel(lastAgentId)}</span>
                  </>
                )}
                {lastTime && <span>{formatRelativeTime(lastTime)}</span>}
                {briefing.git.isRepo && (
                  <>
                    <span>·</span>
                    <span className="tabular-nums">
                      {briefing.git.clean
                        ? '文件已整理好'
                        : `刚改过 ${briefing.git.changedFiles.length} 个文件`}
                    </span>
                  </>
                )}
              </div>
              <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                {lastExcerpt || '还没有进度小结。直接点右侧按钮，就能把当前项目情况带给另一个 AI。'}
              </p>
            </div>
            <button
              onClick={() => void copyBriefing()}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
            >
              {briefingCopied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  带进度接着聊
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Progress bar while syncing */}
      {progress && progress.done !== undefined && progress.total !== undefined && (
        <div className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>正在同步最新聊天…</span>
            <span className="tabular-nums text-[var(--text-muted)]">
              {progress.done} / {progress.total}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
              style={{
                width: `${Math.round((progress.done / Math.max(progress.total, 1)) * 100)}%`
              }}
            />
          </div>
        </div>
      )}

      {/* Filter & search controls */}
      <div className="mb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs">
            <button
              onClick={() => setScope('global')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                effectiveScope === 'global'
                  ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              全部聊天
            </button>
            <button
              disabled={!active}
              onClick={() => setScope('project')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40 ${
                effectiveScope === 'project'
                  ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {active ? active.name : '当前项目'}
            </button>
          </div>

          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (!e.target.value.trim()) {
                  setSubmittedQuery('')
                  setHits([])
                }
              }}
              onKeyDown={(e) => e.key === 'Enter' && doSearch()}
              placeholder="搜项目名、对话标题或聊天内容…"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] py-2 pl-9 pr-14 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
            {query ? (
              <button
                onClick={() => {
                  setQuery('')
                  setSubmittedQuery('')
                  setHits([])
                }}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] sm:inline">
                Ctrl+K
              </kbd>
            )}
          </div>
          <button
            onClick={doSearch}
            className="cursor-pointer rounded-xl bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            搜索
          </button>
        </div>

        {/* Agent filter pills with counts */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            aria-label="全部"
            onClick={() => setAgentFilter('all')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              agentFilter === 'all'
                ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
                : 'border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span>全部</span>
            <span className="tabular-nums opacity-70">{agentCounts.all ?? 0}</span>
          </button>
          {AGENT_ORDER.map((id) => {
            const v = agentVisual(id)
            const selected = agentFilter === id
            const count = agentCounts[id] ?? 0
            return (
              <button
                key={id}
                aria-label={v.label}
                onClick={() => setAgentFilter(id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: v.dot }} />
                <span>{v.label}</span>
                {count > 0 && <span className="tabular-nums opacity-65">{count}</span>}
              </button>
            )
          })}
          <span className="ml-auto text-xs tabular-nums text-[var(--text-muted)]">
            {searchResult
              ? searching
                ? '搜索中…'
                : effectiveScope === 'global' && viewMode === 'project'
                  ? searchResult.matchedProjects.length === 0 &&
                    searchResult.otherMatches.length === 0
                    ? '没找到相关结果'
                    : [
                        searchResult.matchedProjects.length > 0
                          ? `${searchResult.matchedProjects.length} 个项目`
                          : '',
                        searchResult.otherMatches.length > 0
                          ? `${searchResult.otherMatches.length} 条对话`
                          : ''
                      ]
                        .filter(Boolean)
                        .join('、')
                  : `找到 ${searchResult.timeRanked.length} 条相关对话`
              : `共 ${filteredRows.length} 条聊天`}
          </span>
          {effectiveScope === 'global' && (
            <div className="flex rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs">
              <button
                onClick={() => setView('project')}
                className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 transition-colors ${
                  viewMode === 'project'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Folder className="h-3.5 w-3.5" />
                按项目
              </button>
              <button
                onClick={() => setView('time')}
                className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 transition-colors ${
                  viewMode === 'time'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                按时间
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Search results (project-first in 按项目, title-first in 按时间) */}
      {searchResult && (
        <div className="mb-6 space-y-5">
          {effectiveScope === 'global' && viewMode === 'project' ? (
            <>
              {searchResult.matchedProjects.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)]">
                    <span>匹配的项目</span>
                    <span className="tabular-nums">({searchResult.matchedProjects.length})</span>
                  </div>
                  {searchResult.matchedProjects.map((g) => {
                    const collapsed = Boolean(collapsedGroups[g.key])
                    return (
                      <div
                        key={g.key}
                        className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]"
                        style={{ boxShadow: 'var(--shadow-card)' }}
                      >
                        {renderGroupHeader(g, collapsed, submittedQuery)}
                        {!collapsed && (
                          <div className="divide-y divide-[var(--border)]/70 border-t border-[var(--border)]">
                            {g.conversations.map((c) => (
                              <ConversationRowItem
                                key={c.id}
                                conv={c}
                                variant="grouped"
                                query={submittedQuery}
                                copying={copyingId === c.id}
                                copied={copiedId === c.id}
                                onOpen={() => void openConversation(c)}
                                onCopy={() => void copyConversationRelay(c)}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </section>
              )}

              {searchResult.otherMatches.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)]">
                    <span>相关对话</span>
                    <span className="tabular-nums">({searchResult.otherMatches.length})</span>
                  </div>
                  {searchResult.otherMatches.map((item) => (
                    <SearchResultCard
                      key={item.conv.id}
                      item={item}
                      query={submittedQuery}
                      copying={copyingId === item.conv.id}
                      copied={copiedId === item.conv.id}
                      onOpen={() => void openConversation(item.conv)}
                      onCopy={() => void copyConversationRelay(item.conv)}
                    />
                  ))}
                </section>
              )}

              {!searching &&
                searchResult.matchedProjects.length === 0 &&
                searchResult.otherMatches.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center">
                    <div className="text-sm text-[var(--text-muted)]">
                      没找到包含「{submittedQuery}」的项目或聊天，换个关键词试试吧。
                    </div>
                    <button
                      onClick={clearFilters}
                      className="mt-3 cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      清空筛选
                    </button>
                  </div>
                )}
            </>
          ) : (
            <>
              {searchResult.titleMatches.length > 0 && (
                <section className="space-y-2">
                  {searchResult.contentMatches.length > 0 && (
                    <div className="flex items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)]">
                      <span>标题匹配</span>
                      <span className="tabular-nums">({searchResult.titleMatches.length})</span>
                    </div>
                  )}
                  {searchResult.titleMatches.map((item) => (
                    <SearchResultCard
                      key={item.conv.id}
                      item={item}
                      query={submittedQuery}
                      copying={copyingId === item.conv.id}
                      copied={copiedId === item.conv.id}
                      onOpen={() => void openConversation(item.conv)}
                      onCopy={() => void copyConversationRelay(item.conv)}
                    />
                  ))}
                </section>
              )}

              {searchResult.contentMatches.length > 0 && (
                <section className="space-y-2">
                  {searchResult.titleMatches.length > 0 && (
                    <div className="flex items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)]">
                      <span>内容匹配</span>
                      <span className="tabular-nums">({searchResult.contentMatches.length})</span>
                    </div>
                  )}
                  {searchResult.contentMatches.map((item) => (
                    <SearchResultCard
                      key={item.conv.id}
                      item={item}
                      query={submittedQuery}
                      copying={copyingId === item.conv.id}
                      copied={copiedId === item.conv.id}
                      onOpen={() => void openConversation(item.conv)}
                      onCopy={() => void copyConversationRelay(item.conv)}
                    />
                  ))}
                </section>
              )}

              {!searching && searchResult.timeRanked.length === 0 && (
                <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center">
                  <div className="text-sm text-[var(--text-muted)]">
                    没找到包含「{submittedQuery}」的对话，换个关键词试试吧。
                  </div>
                  <button
                    onClick={clearFilters}
                    className="mt-3 cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    清空筛选
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Conversation list (project-grouped or flat timeline) */}
      {!searchResult && (
        <div className="space-y-4">
          {effectiveScope === 'global' && viewMode === 'project' ? (
            <>
              {grouped.groups.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                      <span>项目</span>
                      <span className="tabular-nums">({grouped.groups.length})</span>
                    </div>
                    <button
                      onClick={toggleAllGroups}
                      className="cursor-pointer rounded-lg px-2 py-1 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {allGroupsCollapsed ? '全部展开' : '全部收起'}
                    </button>
                  </div>

                  {grouped.groups.map((g) => {
                    const collapsed = Boolean(collapsedGroups[g.key])
                    const isExpanded = Boolean(expandedGroups[g.key])
                    const visibleConvs = isExpanded
                      ? g.conversations
                      : g.conversations.slice(0, GROUP_PREVIEW_LIMIT)
                    const hiddenCount = g.conversations.length - visibleConvs.length
                    return (
                      <div
                        key={g.key}
                        className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]"
                        style={{ boxShadow: 'var(--shadow-card)' }}
                      >
                        {renderGroupHeader(g, collapsed)}

                        {!collapsed && (
                          <div className="divide-y divide-[var(--border)]/70 border-t border-[var(--border)]">
                            {visibleConvs.map((c) => (
                              <ConversationRowItem
                                key={c.id}
                                conv={c}
                                variant="grouped"
                                copying={copyingId === c.id}
                                copied={copiedId === c.id}
                                onOpen={() => void openConversation(c)}
                                onCopy={() => void copyConversationRelay(c)}
                              />
                            ))}
                            {(hiddenCount > 0 ||
                              (isExpanded && g.conversations.length > GROUP_PREVIEW_LIMIT)) && (
                              <button
                                onClick={() =>
                                  setExpandedGroups((prev) => ({
                                    ...prev,
                                    [g.key]: !prev[g.key]
                                  }))
                                }
                                className="flex w-full cursor-pointer items-center justify-center gap-1 py-2 text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--accent)]"
                              >
                                {isExpanded ? (
                                  <>
                                    收起部分 <ChevronUp className="h-3.5 w-3.5" />
                                  </>
                                ) : (
                                  <>
                                    展开全部 ({g.conversations.length} 条)
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </section>
              )}

              {grouped.ungrouped.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center gap-1.5 px-1 text-xs font-medium text-[var(--text-muted)]">
                    <span>未归类对话</span>
                    <span className="tabular-nums">({grouped.ungrouped.length})</span>
                  </div>
                  {grouped.ungrouped.map((c) => (
                    <ConversationRowItem
                      key={c.id}
                      conv={c}
                      variant="card"
                      projects={projects}
                      copying={copyingId === c.id}
                      copied={copiedId === c.id}
                      onAssign={(pid) => void assignProject(c.id, pid)}
                      onOpen={() => void openConversation(c)}
                      onCopy={() => void copyConversationRelay(c)}
                    />
                  ))}
                </section>
              )}
            </>
          ) : (
            <div className="space-y-2">
              {filteredRows.map((c) => {
                const meta = resolveConversationProjectMeta(c, projects, workspaceNames)
                return (
                  <ConversationRowItem
                    key={c.id}
                    conv={c}
                    variant="card"
                    meta={meta}
                    copying={copyingId === c.id}
                    copied={copiedId === c.id}
                    onOpen={() => void openConversation(c)}
                    onCopy={() => void copyConversationRelay(c)}
                  />
                )
              })}
            </div>
          )}

          {filteredRows.length === 0 && (
            <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-10 text-center">
              <FileText className="mx-auto mb-3 h-8 w-8 text-[var(--text-muted)] opacity-60" />
              <div className="text-sm font-medium text-[var(--text-primary)]">
                {allRows.length === 0 ? '还没有读到聊天记录' : '这个筛选下暂时没有聊天'}
              </div>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {allRows.length === 0
                  ? '点一下「立即扫描」，软件会自动把各家工具的聊天整理过来。'
                  : '清空筛选即可看到其他记录。'}
              </p>
              <div className="mt-4">
                {allRows.length === 0 ? (
                  <button
                    onClick={() => void syncAll()}
                    disabled={busy}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                    {busy ? '正在扫描…' : '立即扫描'}
                  </button>
                ) : (
                  <button
                    onClick={clearFilters}
                    className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    清空筛选
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Slide-over conversation reader */}
      {open && (
        <div
          className="as-backdrop-enter fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-[2px]"
          onClick={() => {
            setOpen(null)
            setResumePreview(null)
          }}
        >
          <div
            className="as-drawer-enter flex h-full w-full max-w-[680px] flex-col border-l border-[var(--border)] bg-[var(--bg-canvas)]"
            style={{ boxShadow: 'var(--shadow-pop)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-[var(--border)] bg-[var(--bg-surface)] px-6 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: agentVisual(open.conv.agentId).softBg,
                        color: agentVisual(open.conv.agentId).text
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: agentVisual(open.conv.agentId).dot }}
                      />
                      {agentLabel(open.conv.agentId)}
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">
                      {open.loaded ? `${open.messages.length} 条消息` : '加载中…'}
                    </span>
                  </div>
                  <h2 className="mt-1.5 truncate text-base font-semibold text-[var(--text-primary)]">
                    {open.conv.title || '未命名聊天'}
                  </h2>
                </div>
                <button
                  onClick={() => {
                    setOpen(null)
                    setResumePreview(null)
                  }}
                  aria-label="关闭"
                  className="shrink-0 cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void copyConversationRelay(open.conv)}
                  disabled={copyingId === open.conv.id}
                  className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {copiedId === open.conv.id ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      复制给别的 AI 接着聊
                    </>
                  )}
                </button>
                <button
                  onClick={() => void saveProgressSummary(open.conv)}
                  disabled={open.conv.projectId === GLOBAL_PROJECT_ID && !active}
                  className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  记成进度小结
                </button>
                <select
                  aria-label="归属项目"
                  value={open.conv.projectId}
                  onChange={(e) => void assignProject(open.conv.id, e.target.value)}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value={GLOBAL_PROJECT_ID}>未归类</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      文件夹：{p.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => setExpandTools((v) => !v)}
                  className="ml-auto flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {expandTools ? (
                    <>
                      收起过程 <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      展开过程 <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>
            </div>

            {resumePreview && (
              <div className="border-b border-[var(--border)] bg-[var(--accent-soft)]/50 px-6 py-2.5 text-xs text-[var(--accent)]">
                已复制 {resumePreview.includedMessages} 条最近对话（含项目背景），直接去别的 AI
                粘贴发送即可。
              </div>
            )}

            <div className="min-h-0 flex-1 space-y-3 overflow-auto p-6">
              {!open.loaded ? (
                <div className="space-y-3">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-20 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]/70"
                    />
                  ))}
                </div>
              ) : open.messages.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border)] py-10 text-center text-sm text-[var(--text-muted)]">
                  这条聊天还没有可显示的消息内容。
                </div>
              ) : (
                open.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl border p-4 ${
                      m.role === 'user'
                        ? 'border-[var(--accent)]/20 bg-[var(--accent-soft)]/45'
                        : 'border-[var(--border)] bg-[var(--bg-surface)]'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        {m.role === 'user' ? '我' : agentLabel(open.conv.agentId)}
                      </span>
                      {m.timestamp && <span>{formatRelativeTime(m.timestamp)}</span>}
                    </div>
                    <MarkdownView content={m.content ?? ''} defaultToolsExpanded={expandTools} />
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ConversationRowItem({
  conv,
  variant,
  meta,
  query,
  projects,
  copying,
  copied,
  onAssign,
  onOpen,
  onCopy
}: {
  conv: ConversationRow
  variant: 'grouped' | 'card'
  meta?: ConversationProjectMeta | null
  query?: string
  projects?: ProjectRow[]
  copying: boolean
  copied: boolean
  onAssign?: (projectId: string) => void
  onOpen: () => void
  onCopy: () => void
}): React.ReactElement {
  const v = agentVisual(conv.agentId)
  const activeTime = conv.updatedAt || conv.startedAt || conv.importedAt
  const containerClass =
    variant === 'grouped'
      ? 'group flex items-center justify-between gap-3 py-2.5 pl-9 pr-4 transition-colors hover:bg-[var(--bg-canvas)]/70'
      : 'group flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3.5 transition-all hover:border-[var(--border-strong)]'

  return (
    <div
      className={containerClass}
      style={variant === 'card' ? { boxShadow: 'var(--shadow-card)' } : undefined}
    >
      <button onClick={onOpen} className="min-w-0 flex-1 cursor-pointer text-left">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{ backgroundColor: v.softBg, color: v.text }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: v.dot }} />
            {v.label}
          </span>
          <span
            className={`truncate font-medium text-[var(--text-primary)] ${
              variant === 'grouped' ? 'text-[13.5px]' : 'text-[14px]'
            }`}
          >
            {query ? (
              <HighlightText text={conv.title || '未命名聊天'} query={query} />
            ) : (
              conv.title || '未命名聊天'
            )}
          </span>
          {meta && (
            <span
              title={meta.subtitle ?? undefined}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              <Folder className="h-3 w-3" />
              {meta.name}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span className="tabular-nums">{conv.messageCount} 条消息</span>
          <span>·</span>
          <span>{formatRelativeTime(activeTime)}</span>
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        {onAssign && projects && projects.length > 0 && (
          <select
            aria-label="归到项目"
            value=""
            onChange={(e) => {
              if (e.target.value) onAssign(e.target.value)
            }}
            className="max-w-[110px] cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[11px] text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
          >
            <option value="">归到项目…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={onCopy}
          disabled={copying}
          className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
            copied
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'
          }`}
        >
          {copying ? (
            '复制中…'
          ) : copied ? (
            <>
              已复制
              <Check className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              接着聊
              <ArrowRight className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>
    </div>
  )
}

function SearchResultCard({
  item,
  query,
  copying,
  copied,
  onOpen,
  onCopy
}: {
  item: SearchConversationItem
  query: string
  copying: boolean
  copied: boolean
  onOpen: () => void
  onCopy: () => void
}): React.ReactElement {
  const { conv, projectMeta, matchKind, snippet, hitTimestamp } = item
  const v = agentVisual(conv.agentId)
  const displayTime = hitTimestamp || conv.updatedAt || conv.startedAt || conv.importedAt
  return (
    <div
      className="group flex items-start justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3.5 transition-all hover:border-[var(--border-strong)]"
      style={{ boxShadow: 'var(--shadow-card)' }}
    >
      <button onClick={onOpen} className="min-w-0 flex-1 cursor-pointer text-left">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{ backgroundColor: v.softBg, color: v.text }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: v.dot }} />
            {v.label}
          </span>
          <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
            <HighlightText text={conv.title || '未命名聊天'} query={query} />
          </span>
          {projectMeta && (
            <span
              title={projectMeta.subtitle ?? undefined}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              <Folder className="h-3 w-3" />
              {projectMeta.name}
            </span>
          )}
          <span
            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
              matchKind === 'title'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
            }`}
          >
            {matchKind === 'title' ? '标题命中' : '内容命中'}
          </span>
          {displayTime && (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
              {formatRelativeTime(displayTime)}
            </span>
          )}
        </div>
        {snippet && (
          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            <SnippetText snippet={snippet} />
          </p>
        )}
      </button>
      <button
        onClick={onCopy}
        disabled={copying}
        className={`mt-0.5 flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
          copied
            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'
        }`}
      >
        {copying ? (
          '复制中…'
        ) : copied ? (
          <>
            已复制
            <Check className="h-3.5 w-3.5" />
          </>
        ) : (
          <>
            接着聊
            <ArrowRight className="h-3.5 w-3.5" />
          </>
        )}
      </button>
    </div>
  )
}

function HighlightText({ text, query }: { text: string; query: string }): React.ReactElement {
  const q = query.trim()
  if (!q) return <>{text}</>
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark
            key={i}
            className="rounded bg-[var(--warning-soft)] px-0.5 font-semibold text-[var(--warning)]"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  )
}

function SnippetText({ snippet }: { snippet: string }): React.ReactElement {
  const parts = snippet.split(/(\[[^\]]+\])/g)
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('[') && part.endsWith(']') && part.length >= 2 ? (
          <mark
            key={i}
            className="rounded bg-[var(--warning-soft)] px-0.5 font-medium text-[var(--warning)]"
          >
            {part.slice(1, -1)}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  )
}
