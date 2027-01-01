import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ExternalLink, Folder, MessageSquare, Sparkles, X } from 'lucide-react'
import type { ProjectRow } from '@agent-switch/core'
import { api, type ConversationRow, type QuickRelayResult } from '../lib/api'
import { sortConversationsByLatest } from '../lib/grouping'
import { AGENT_ORDER, agentVisual, formatRelativeTime, friendlyError } from '../lib/labels'
import { applyTheme, getStoredTheme } from '../lib/theme'

const LAST_RELAY_TARGET_KEY = 'as.lastRelayTarget'

function readLastTarget(): string {
  try {
    const v = localStorage.getItem(LAST_RELAY_TARGET_KEY)
    if (v && (AGENT_ORDER as readonly string[]).includes(v)) return v
  } catch {
    /* ignore */
  }
  return AGENT_ORDER[0]
}

export default function QuickRelayPopup(): React.ReactElement {
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [recentChats, setRecentChats] = useState<ConversationRow[]>([])
  const [contextMode, setContextMode] = useState<'project' | 'chat'>('project')
  const [selectedProjectId, setSelectedProjectId] = useState<string>('')
  const [selectedChatId, setSelectedChatId] = useState<string>('')
  const [targetId, setTargetId] = useState<string>(() => readLastTarget())
  const [preview, setPreview] = useState<QuickRelayResult | null>(null)
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearHideTimer = useCallback((): void => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const selectTarget = useCallback((id: string): void => {
    setTargetId(id)
    try {
      localStorage.setItem(LAST_RELAY_TARGET_KEY, id)
    } catch {
      /* ignore */
    }
  }, [])

  const hideNow = useCallback((): void => {
    clearHideTimer()
    setCopiedTarget(null)
    void api.window.hideQuickRelay()
  }, [clearHideTimer])

  const copyFor = useCallback(
    async (chosenTarget?: string): Promise<void> => {
      const target = chosenTarget ?? targetId
      clearHideTimer()
      selectTarget(target)
      setBusy(true)
      setError(null)
      try {
        const res = await api.conv.quickRelay({
          projectId: contextMode === 'project' ? selectedProjectId || undefined : undefined,
          conversationId: contextMode === 'chat' ? selectedChatId || undefined : undefined,
          targetAgent: target,
          copyToClipboard: true
        })
        if (!res.copied) {
          await api.clipboard.write(res.markdown)
        }
        setCopiedTarget(target)
        hideTimerRef.current = setTimeout(() => {
          hideTimerRef.current = null
          setCopiedTarget(null)
          void api.window.hideQuickRelay()
        }, 720)
      } catch (e) {
        setError(friendlyError(e))
      } finally {
        setBusy(false)
      }
    },
    [clearHideTimer, contextMode, selectedChatId, selectedProjectId, selectTarget, targetId]
  )

  // Initial sync & window focus refresh
  useEffect(() => {
    const syncState = (): void => {
      clearHideTimer()
      setCopiedTarget(null)
      setError(null)
      setTargetId(readLastTarget())
      void (async () => {
        try {
          const prefs = await api.prefs.get()
          applyTheme(prefs.theme)
        } catch {
          applyTheme(getStoredTheme())
        }
        try {
          const [projList, convList] = await Promise.all([
            api.projects.list(),
            api.conv.list({ limit: 20 }).catch(() => [])
          ])
          const topProjects = projList.slice(0, 5)
          const topChats = sortConversationsByLatest(convList).slice(0, 5)
          setProjects(topProjects)
          setRecentChats(topChats)

          const stored =
            localStorage.getItem('as.activeProject') ?? localStorage.getItem('cas.activeProject')
          if (stored && projList.some((p) => p.id === stored)) {
            setSelectedProjectId(stored)
          } else if (topProjects.length > 0) {
            setSelectedProjectId((prev) =>
              prev && topProjects.some((p) => p.id === prev) ? prev : topProjects[0].id
            )
          } else {
            setSelectedProjectId('')
          }

          if (topChats.length > 0) {
            setSelectedChatId((prev) =>
              prev && topChats.some((c) => c.id === prev) ? prev : topChats[0].id
            )
          } else {
            setSelectedChatId('')
          }

          if (topProjects.length === 0 && topChats.length > 0) {
            setContextMode('chat')
          }
        } catch {
          /* ignore */
        }
      })()
    }

    syncState()
    window.addEventListener('focus', syncState)
    return () => {
      window.removeEventListener('focus', syncState)
      clearHideTimer()
    }
  }, [clearHideTimer])

  // Keyboard shortcuts: Esc hides, 1-6 picks target AI, Enter copies immediately & hides
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        hideNow()
        return
      }
      if (e.key >= '1' && e.key <= String(AGENT_ORDER.length)) {
        e.preventDefault()
        const idx = Number(e.key) - 1
        selectTarget(AGENT_ORDER[idx])
        return
      }
      if (e.key === 'Enter' && !busy) {
        e.preventDefault()
        void copyFor()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, copyFor, hideNow, selectTarget])

  // Live preview snippet of what will be copied
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await api.conv.quickRelay({
            projectId: contextMode === 'project' ? selectedProjectId || undefined : undefined,
            conversationId: contextMode === 'chat' ? selectedChatId || undefined : undefined,
            targetAgent: targetId,
            copyToClipboard: false
          })
          if (!cancelled) setPreview(res)
        } catch {
          if (!cancelled) setPreview(null)
        }
      })()
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [contextMode, selectedProjectId, selectedChatId, targetId])

  const previewSnippet = preview?.markdown
    ? preview.markdown
        .replace(/^#+\s*/gm, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120)
    : ''

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] p-3.5 text-[var(--text-primary)]">
      {/* Header */}
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-semibold leading-tight text-[var(--text-primary)]">
              快速换个 AI 接着聊
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              按 1–{AGENT_ORDER.length} 选工具，回车直接复制
            </div>
          </div>
        </div>
        <button
          onClick={hideNow}
          aria-label="关闭"
          className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Context picker: top 5 projects & top 5 recent chats */}
      {(projects.length > 0 || recentChats.length > 0) && (
        <div className="mb-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-2">
          <div className="mb-1.5 flex items-center gap-1 text-[11px]">
            <button
              onClick={() => setContextMode('project')}
              className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
                contextMode === 'project'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Folder className="h-3 w-3" />
              项目 ({projects.length})
            </button>
            <button
              onClick={() => setContextMode('chat')}
              className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
                contextMode === 'chat'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <MessageSquare className="h-3 w-3" />
              最近聊天 ({recentChats.length})
            </button>
          </div>

          {contextMode === 'project' ? (
            <div className="flex flex-wrap gap-1">
              <button
                onClick={() => setSelectedProjectId('')}
                className={`cursor-pointer rounded-lg px-2 py-1 text-[11px] transition-colors ${
                  selectedProjectId === ''
                    ? 'bg-[var(--text-primary)] font-medium text-[var(--bg-surface)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                最近进度
              </button>
              {projects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setSelectedProjectId(p.id)}
                  title={p.rootPath}
                  className={`max-w-[140px] cursor-pointer truncate rounded-lg px-2 py-1 text-[11px] transition-colors ${
                    selectedProjectId === p.id
                      ? 'bg-[var(--text-primary)] font-medium text-[var(--bg-surface)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {p.name}
                </button>
              ))}
            </div>
          ) : (
            <div className="max-h-[96px] space-y-1 overflow-auto">
              {recentChats.length === 0 ? (
                <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">暂无最近聊天</div>
              ) : (
                recentChats.map((c) => {
                  const v = agentVisual(c.agentId)
                  const active = selectedChatId === c.id
                  return (
                    <button
                      key={c.id}
                      onClick={() => setSelectedChatId(c.id)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11px] transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: v.dot }}
                        />
                        <span className="truncate">{c.title || '未命名聊天'}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                        {formatRelativeTime(c.updatedAt || c.startedAt || c.importedAt)}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="mb-2 rounded-lg bg-[var(--danger-soft)] px-3 py-1.5 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      {/* Target AI buttons (1-6) */}
      <div className="flex-1 space-y-1.5 overflow-auto">
        {AGENT_ORDER.map((id, idx) => {
          const v = agentVisual(id)
          const done = copiedTarget === id
          const selected = targetId === id
          return (
            <button
              key={id}
              disabled={busy}
              onClick={() => void copyFor(id)}
              className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left transition-all disabled:opacity-50 ${
                selected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/60'
                  : 'border-[var(--border)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)]/35'
              }`}
            >
              <span className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-[var(--bg-subtle)] text-[10px] font-medium tabular-nums text-[var(--text-muted)]">
                  {idx + 1}
                </span>
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: v.dot }} />
                <span>{done ? `已复制，粘贴给 ${v.label}` : `复制给 ${v.label}`}</span>
              </span>
              {done ? (
                <Check className="h-4 w-4 text-[var(--accent)]" />
              ) : (
                <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
            </button>
          )
        })}
      </div>

      {/* Compact live preview snippet */}
      {previewSnippet && (
        <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2">
          <div className="mb-0.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span className="truncate font-medium">
              将复制：{preview?.title || preview?.sourceLabel || '当前进度'}
            </span>
            <span className="shrink-0 tabular-nums">{preview?.charCount ?? 0} 字</span>
          </div>
          <p className="line-clamp-2 text-[11px] leading-snug text-[var(--text-secondary)]">
            {previewSnippet}
          </p>
        </div>
      )}

      {/* Footer */}
      <div className="mt-2 flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px] text-[var(--text-muted)]">
        <span>Enter 复制 · Esc 隐藏</span>
        <button
          onClick={() => void api.window.showMain()}
          className="flex cursor-pointer items-center gap-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          打开主界面
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}
