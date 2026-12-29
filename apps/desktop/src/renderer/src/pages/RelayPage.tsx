import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  BookmarkPlus,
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
  groupConversationsByProject,
  resolveConversationProjectMeta,
  sortConversationsByLatest,
  type SearchConversationItem
} from '../lib/grouping'
import {
  AGENT_ORDER,
  agentLabel,
  agentVisual,
  formatRelativeTime,
  friendlyError
} from '../lib/labels'
import MarkdownView from '../components/MarkdownView'

const VIEW_MODE_KEY = 'as.relayViewMode'
const COLLAPSED_GROUPS_KEY = 'as.collapsedProjectGroups'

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
  onToast
}: {
  active: ProjectRow | null
  projects: ProjectRow[]
  onToast: (msg: string) => void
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
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({})
  const [rows, setRows] = useState<ConversationRow[]>([])
  const [briefing, setBriefing] = useState<WorkBriefing | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<{ conv: ConversationRow; messages: MessageRow[] } | null>(null)
  const [expandTools, setExpandTools] = useState(false)
  const [resumePreview, setResumePreview] = useState<ResumePackResult | null>(null)
  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState<string>('all')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [progress, setProgress] = useState<ConvProgress | null>(null)
  const [copyingId, setCopyingId] = useState<string | null>(null)

  const effectiveScope: 'global' | 'project' = active && scope === 'project' ? 'project' : 'global'

  const projectNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of projects) m.set(p.id, p.name)
    return m
  }, [projects])

  const refresh = useCallback(async (): Promise<void> => {
    const [list, wsNames] = await Promise.all([
      effectiveScope === 'project' && active
        ? api.conv.list({ projectId: active.id, limit: 300 })
        : api.conv.list({ limit: 300 }),
      api.conv.workspaceNames().catch(() => ({}))
    ])
    setRows(list)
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
  }, [effectiveScope, active])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [list, wsNames] = await Promise.all([
          effectiveScope === 'project' && active
            ? api.conv.list({ projectId: active.id, limit: 300 })
            : api.conv.list({ limit: 300 }),
          api.conv.workspaceNames().catch(() => ({}))
        ])
        if (!cancelled) {
          setRows(list)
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
  }, [effectiveScope, active])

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

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(null)
        setResumePreview(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const filteredRows = useMemo(() => {
    return sortConversationsByLatest(
      rows.filter((c) => agentFilter === 'all' || c.agentId === agentFilter)
    )
  }, [rows, agentFilter])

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
      onToast(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  // Re-run content search whenever query, agent filter, or scope changes
  useEffect(() => {
    const q = submittedQuery.trim()
    if (!q) return
    let cancelled = false
    void (async () => {
      setSearching(true)
      try {
        const res = await api.conv.search({
          query: q,
          projectId: effectiveScope === 'project' && active ? active.id : undefined,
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

  const searchResult = useMemo(() => {
    const q = submittedQuery.trim()
    if (!q) return null
    return buildSearchResults({
      query: q,
      filteredRows,
      contentHits: hits,
      agentFilter,
      projects,
      workspaceNames
    })
  }, [submittedQuery, filteredRows, hits, agentFilter, projects, workspaceNames])

  const doSearch = (): void => {
    const q = query.trim()
    if (!q) {
      setSubmittedQuery('')
      setHits([])
      return
    }
    setSubmittedQuery(q)
  }

  const copyConversationRelay = async (c: ConversationRow): Promise<void> => {
    setCopyingId(c.id)
    try {
      const pack = await api.conv.buildResumePack({
        conversationId: c.id,
        projectId: c.projectId !== GLOBAL_PROJECT_ID ? c.projectId : active?.id
      })
      await navigator.clipboard?.writeText(pack.markdown)
      setResumePreview(pack)
      onToast('已复制进度，直接粘贴给另一个 AI 即可接着聊。')
    } catch (e) {
      onToast(friendlyError(e))
    } finally {
      setCopyingId(null)
    }
  }

  const copyBriefing = async (): Promise<void> => {
    if (!briefing) return
    try {
      await navigator.clipboard?.writeText(briefing.briefingMarkdown)
      onToast(`已复制「${briefing.project.name}」的当前进度，粘贴给任意 AI 即可继续。`)
    } catch (e) {
      onToast(friendlyError(e))
    }
  }

  const openConversation = async (c: ConversationRow): Promise<void> => {
    try {
      const messages = await api.conv.messages(c.id)
      setResumePreview(null)
      setOpen({ conv: c, messages })
    } catch (e) {
      onToast(friendlyError(e))
    }
  }

  const assignProject = async (conversationId: string, projectId: string): Promise<void> => {
    try {
      const updated = await api.conv.assignProject(conversationId, projectId)
      setOpen((prev) => (prev ? { ...prev, conv: updated } : null))
      await refresh()
      const targetName =
        projectId === GLOBAL_PROJECT_ID ? '未归类' : (projectNames.get(projectId) ?? '项目')
      onToast(`已归类到「${targetName}」。`)
    } catch (e) {
      onToast(friendlyError(e))
    }
  }

  const saveProgressSummary = async (c: ConversationRow): Promise<void> => {
    const targetPid = c.projectId !== GLOBAL_PROJECT_ID ? c.projectId : active?.id
    if (!targetPid) {
      onToast('请先在上方给这条聊天选一个所属文件夹。')
      return
    }
    try {
      await api.conv.createHandoff({ conversationId: c.id, projectId: targetPid })
      await refresh()
      onToast('已记成进度小结，下次切换 AI 时会自动带上。')
    } catch (e) {
      onToast(friendlyError(e))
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

  return (
    <div className="mx-auto max-w-4xl px-8 py-7">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">最近聊天</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            所有 AI 的聊天都在这里，点一下「接着聊」就能把进度带去别的工具。
          </p>
        </div>
        <button
          onClick={() => void syncAll()}
          disabled={busy}
          className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          {busy ? '正在刷新…' : '刷新记录'}
        </button>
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
              <Copy className="h-3.5 w-3.5" />
              带进度接着聊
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
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] py-2 pl-9 pr-9 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
            {query && (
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
            )}
          </div>
          <button
            onClick={doSearch}
            className="cursor-pointer rounded-xl bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            搜索
          </button>
        </div>

        {/* Agent filter pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setAgentFilter('all')}
            className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              agentFilter === 'all'
                ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
                : 'border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            全部
          </button>
          {AGENT_ORDER.map((id) => {
            const v = agentVisual(id)
            const selected = agentFilter === id
            return (
              <button
                key={id}
                onClick={() => setAgentFilter(id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: v.dot }} />
                {v.label}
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
                        <button
                          onClick={() => toggleGroup(g.key)}
                          aria-expanded={!collapsed}
                          title={g.subtitle ?? undefined}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-subtle)]/70"
                        >
                          <div className="flex min-w-0 items-center gap-2">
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
                              <HighlightText text={g.name} query={submittedQuery} />
                            </span>
                            <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
                              {g.conversations.length}
                            </span>
                          </div>
                          {g.latestMs > 0 && (
                            <span className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
                              {formatRelativeTime(new Date(g.latestMs).toISOString())}
                            </span>
                          )}
                        </button>
                        {!collapsed && (
                          <div className="divide-y divide-[var(--border)]/70 border-t border-[var(--border)]">
                            {g.conversations.map((c) => {
                              const v = agentVisual(c.agentId)
                              const activeTime = c.updatedAt || c.startedAt || c.importedAt
                              return (
                                <div
                                  key={c.id}
                                  className="group flex items-center justify-between gap-4 py-2.5 pl-9 pr-4 transition-colors hover:bg-[var(--bg-canvas)]/70"
                                >
                                  <button
                                    onClick={() => void openConversation(c)}
                                    className="min-w-0 flex-1 cursor-pointer text-left"
                                  >
                                    <div className="flex items-center gap-2">
                                      <span
                                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                                        style={{ backgroundColor: v.softBg, color: v.text }}
                                      >
                                        <span
                                          className="h-1.5 w-1.5 rounded-full"
                                          style={{ backgroundColor: v.dot }}
                                        />
                                        {v.label}
                                      </span>
                                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                                        <HighlightText
                                          text={c.title || '未命名聊天'}
                                          query={submittedQuery}
                                        />
                                      </span>
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                                      <span className="tabular-nums">{c.messageCount} 条消息</span>
                                      <span>·</span>
                                      <span>{formatRelativeTime(activeTime)}</span>
                                    </div>
                                  </button>
                                  <button
                                    onClick={() => void copyConversationRelay(c)}
                                    disabled={copyingId === c.id}
                                    className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
                                  >
                                    {copyingId === c.id ? (
                                      '复制中…'
                                    ) : (
                                      <>
                                        接着聊
                                        <ArrowRight className="h-3.5 w-3.5" />
                                      </>
                                    )}
                                  </button>
                                </div>
                              )
                            })}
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
                      onOpen={() => void openConversation(item.conv)}
                      onCopy={() => void copyConversationRelay(item.conv)}
                    />
                  ))}
                </section>
              )}

              {!searching &&
                searchResult.matchedProjects.length === 0 &&
                searchResult.otherMatches.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center text-sm text-[var(--text-muted)]">
                    没找到包含「{submittedQuery}」的项目或聊天，换个关键词试试吧。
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
                      onOpen={() => void openConversation(item.conv)}
                      onCopy={() => void copyConversationRelay(item.conv)}
                    />
                  ))}
                </section>
              )}

              {!searching && searchResult.timeRanked.length === 0 && (
                <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-8 text-center text-sm text-[var(--text-muted)]">
                  没找到包含「{submittedQuery}」的对话，换个关键词试试吧。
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
                    return (
                      <div
                        key={g.key}
                        className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]"
                        style={{ boxShadow: 'var(--shadow-card)' }}
                      >
                        <button
                          onClick={() => toggleGroup(g.key)}
                          aria-expanded={!collapsed}
                          title={g.subtitle ?? undefined}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-subtle)]/70"
                        >
                          <div className="flex min-w-0 items-center gap-2">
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
                              {g.name}
                            </span>
                            <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
                              {g.conversations.length}
                            </span>
                          </div>
                          {g.latestMs > 0 && (
                            <span className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
                              {formatRelativeTime(new Date(g.latestMs).toISOString())}
                            </span>
                          )}
                        </button>

                        {!collapsed && (
                          <div className="divide-y divide-[var(--border)]/70 border-t border-[var(--border)]">
                            {g.conversations.map((c) => {
                              const v = agentVisual(c.agentId)
                              const activeTime = c.updatedAt || c.startedAt || c.importedAt
                              return (
                                <div
                                  key={c.id}
                                  className="group flex items-center justify-between gap-4 py-2.5 pl-9 pr-4 transition-colors hover:bg-[var(--bg-canvas)]/70"
                                >
                                  <button
                                    onClick={() => void openConversation(c)}
                                    className="min-w-0 flex-1 cursor-pointer text-left"
                                  >
                                    <div className="flex items-center gap-2">
                                      <span
                                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                                        style={{ backgroundColor: v.softBg, color: v.text }}
                                      >
                                        <span
                                          className="h-1.5 w-1.5 rounded-full"
                                          style={{ backgroundColor: v.dot }}
                                        />
                                        {v.label}
                                      </span>
                                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                                        {c.title || '未命名聊天'}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                                      <span className="tabular-nums">{c.messageCount} 条消息</span>
                                      <span>·</span>
                                      <span>{formatRelativeTime(activeTime)}</span>
                                    </div>
                                  </button>
                                  <button
                                    onClick={() => void copyConversationRelay(c)}
                                    disabled={copyingId === c.id}
                                    className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
                                  >
                                    {copyingId === c.id ? (
                                      '复制中…'
                                    ) : (
                                      <>
                                        接着聊
                                        <ArrowRight className="h-3.5 w-3.5" />
                                      </>
                                    )}
                                  </button>
                                </div>
                              )
                            })}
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
                    <span>对话</span>
                    <span className="tabular-nums">({grouped.ungrouped.length})</span>
                  </div>
                  {grouped.ungrouped.map((c) => {
                    const v = agentVisual(c.agentId)
                    const activeTime = c.updatedAt || c.startedAt || c.importedAt
                    return (
                      <div
                        key={c.id}
                        className="group flex items-center justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3.5 transition-all hover:border-[var(--border-strong)]"
                        style={{ boxShadow: 'var(--shadow-card)' }}
                      >
                        <button
                          onClick={() => void openConversation(c)}
                          className="min-w-0 flex-1 cursor-pointer text-left"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
                              style={{ backgroundColor: v.softBg, color: v.text }}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: v.dot }}
                              />
                              {v.label}
                            </span>
                            <span className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                              {c.title || '未命名聊天'}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                            <span className="tabular-nums">{c.messageCount} 条消息</span>
                            <span>·</span>
                            <span>{formatRelativeTime(activeTime)}</span>
                          </div>
                        </button>
                        <button
                          onClick={() => void copyConversationRelay(c)}
                          disabled={copyingId === c.id}
                          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
                        >
                          {copyingId === c.id ? (
                            '复制中…'
                          ) : (
                            <>
                              接着聊
                              <ArrowRight className="h-3.5 w-3.5" />
                            </>
                          )}
                        </button>
                      </div>
                    )
                  })}
                </section>
              )}
            </>
          ) : (
            <div className="space-y-2">
              {filteredRows.map((c) => {
                const v = agentVisual(c.agentId)
                const meta = resolveConversationProjectMeta(c, projects, workspaceNames)
                const activeTime = c.updatedAt || c.startedAt || c.importedAt
                return (
                  <div
                    key={c.id}
                    className="group flex items-center justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3.5 transition-all hover:border-[var(--border-strong)]"
                    style={{ boxShadow: 'var(--shadow-card)' }}
                  >
                    <button
                      onClick={() => void openConversation(c)}
                      className="min-w-0 flex-1 cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
                          style={{ backgroundColor: v.softBg, color: v.text }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: v.dot }}
                          />
                          {v.label}
                        </span>
                        <span className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                          {c.title || '未命名聊天'}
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
                      <div className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                        <span className="tabular-nums">{c.messageCount} 条消息</span>
                        <span>·</span>
                        <span>{formatRelativeTime(activeTime)}</span>
                      </div>
                    </button>
                    <button
                      onClick={() => void copyConversationRelay(c)}
                      disabled={copyingId === c.id}
                      className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
                    >
                      {copyingId === c.id ? (
                        '复制中…'
                      ) : (
                        <>
                          接着聊
                          <ArrowRight className="h-3.5 w-3.5" />
                        </>
                      )}
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {filteredRows.length === 0 && (
            <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-10 text-center">
              <FileText className="mx-auto mb-3 h-8 w-8 text-[var(--text-muted)] opacity-60" />
              <div className="text-sm font-medium text-[var(--text-primary)]">
                {rows.length === 0 ? '还没有读到聊天记录' : '这个筛选下暂时没有聊天'}
              </div>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {rows.length === 0
                  ? '点一下右上角的「刷新记录」，软件会自动把各家工具的聊天整理过来。'
                  : '切回「全部」或清空筛选即可看到其他记录。'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Slide-over conversation reader */}
      {open && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-[2px]"
          onClick={() => {
            setOpen(null)
            setResumePreview(null)
          }}
        >
          <div
            className="flex h-full w-full max-w-[680px] flex-col border-l border-[var(--border)] bg-[var(--bg-canvas)]"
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
                      {open.messages.length} 条消息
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
                  className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制给别的 AI 接着聊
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
              {open.messages.map((m) => (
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
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SearchResultCard({
  item,
  query,
  copying,
  onOpen,
  onCopy
}: {
  item: SearchConversationItem
  query: string
  copying: boolean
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
        className="mt-0.5 flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
      >
        {copying ? (
          '复制中…'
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
