import { useEffect, useState } from 'react'
import { ArrowRight, Check, ExternalLink, Sparkles, X } from 'lucide-react'
import type { ProjectRow } from '@agent-switch/core'
import { api } from '../lib/api'
import { AGENT_ORDER, agentVisual, friendlyError } from '../lib/labels'
import { applyTheme, getStoredTheme } from '../lib/theme'

export default function QuickRelayPopup(): React.ReactElement {
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const syncState = (): void => {
      void (async () => {
        try {
          const prefs = await api.prefs.get()
          applyTheme(prefs.theme)
        } catch {
          applyTheme(getStoredTheme())
        }
        try {
          const list = await api.projects.list()
          setProjects(list)
          const stored =
            localStorage.getItem('as.activeProject') ?? localStorage.getItem('cas.activeProject')
          if (stored && list.some((p) => p.id === stored)) {
            setSelectedId(stored)
          } else if (list.length > 0) {
            setSelectedId((prev) => (prev && list.some((p) => p.id === prev) ? prev : list[0].id))
          } else {
            setSelectedId('')
          }
        } catch {
          /* ignore */
        }
      })()
    }

    syncState()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void api.window.hideQuickRelay()
    }
    window.addEventListener('focus', syncState)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('focus', syncState)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const copyFor = async (targetId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.conv.quickRelay({
        projectId: selectedId || undefined,
        targetAgent: targetId
      })
      await navigator.clipboard?.writeText(res.markdown)
      setCopiedTarget(targetId)
      setTimeout(() => {
        setCopiedTarget(null)
        void api.window.hideQuickRelay()
      }, 900)
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              快速换个 AI 接着聊
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              点一下就复制好进度，直接粘贴过去
            </div>
          </div>
        </div>
        <button
          onClick={() => void api.window.hideQuickRelay()}
          aria-label="关闭"
          className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {projects.length > 0 && (
        <div className="mb-3">
          <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
            要带走哪个项目的进度？
          </label>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            <option value="">最近一条聊天</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {error && (
        <div className="mb-3 rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      <div className="flex-1 space-y-1.5 overflow-auto">
        {AGENT_ORDER.map((id) => {
          const v = agentVisual(id)
          const done = copiedTarget === id
          return (
            <button
              key={id}
              disabled={busy}
              onClick={() => void copyFor(id)}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left transition-all hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50 disabled:opacity-50"
            >
              <span className="flex items-center gap-2.5 text-sm font-medium text-[var(--text-primary)]">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: v.dot }} />
                {done ? `已复制，粘贴给 ${v.label}` : `复制给 ${v.label}`}
              </span>
              {done ? (
                <Check className="h-4 w-4 text-[var(--accent)]" />
              ) : (
                <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" />
              )}
            </button>
          )
        })}
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--text-muted)]">
        <span>按 Esc 隐藏浮窗</span>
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
