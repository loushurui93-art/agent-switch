import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  ExternalLink,
  FolderPlus,
  MessageSquareText,
  Moon,
  Plug,
  Settings,
  Sparkles,
  Sun
} from 'lucide-react'
import type { ProjectRow } from '@agent-switch/core'
import { api } from './lib/api'
import { AGENT_ORDER, agentVisual, friendlyError } from './lib/labels'
import { applyTheme, getStoredTheme, resolveTheme, type ThemeMode } from './lib/theme'
import RelayPage from './pages/RelayPage'
import NotebookPage, { type NotebookTab } from './pages/NotebookPage'
import ToolsPage from './pages/ToolsPage'
import SettingsPage from './pages/SettingsPage'
import OnboardingWizard from './components/OnboardingWizard'
import QuickRelayPopup from './components/QuickRelayPopup'

type Page = 'relay' | 'notebook' | 'tools' | 'settings'
export type ToastTone = 'success' | 'error' | 'info'

const ACTIVE_PROJECT_KEY = 'as.activeProject'
const LEGACY_ACTIVE_PROJECT_KEY = 'cas.activeProject'
const ONBOARDING_DONE_KEY = 'as.onboardingDone'
const LEGACY_ONBOARDING_DONE_KEY = 'cas.onboardingDone'
const LAST_RELAY_TARGET_KEY = 'as.lastRelayTarget'

function readStoredKey(key: string, legacyKey?: string): string | null {
  try {
    const v = localStorage.getItem(key)
    if (v !== null) return v
    if (legacyKey) {
      const old = localStorage.getItem(legacyKey)
      if (old !== null) {
        localStorage.setItem(key, old)
        return old
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

function readLastRelayTarget(): string {
  const stored = readStoredKey(LAST_RELAY_TARGET_KEY)
  if (stored && (AGENT_ORDER as readonly string[]).includes(stored)) return stored
  return AGENT_ORDER[0]
}

function BrandMark(): React.ReactElement {
  return (
    <svg viewBox="0 0 64 64" className="h-7 w-7 shrink-0" aria-hidden="true">
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="15"
        fill="#FAF8F4"
        stroke="#DDD6C9"
        strokeWidth="2"
      />
      <g transform="translate(32, 32)">
        <g transform="rotate(30)">
          <rect x="-4" y="-19" width="8" height="19" rx="4" fill="#2A9D8F" opacity="0.82" />
        </g>
        <g transform="rotate(150)">
          <rect x="-4" y="-19" width="8" height="19" rx="4" fill="#E77A44" opacity="0.86" />
        </g>
        <g transform="rotate(270)">
          <rect x="-4" y="-19" width="8" height="19" rx="4" fill="#F4B63A" opacity="0.9" />
        </g>
        <g transform="rotate(-12)">
          <rect x="-4.5" y="-20" width="9" height="22" rx="4.5" fill="#0F766E" />
        </g>
        <g transform="rotate(108)">
          <rect x="-4.5" y="-20" width="9" height="22" rx="4.5" fill="#E4693B" />
        </g>
        <g transform="rotate(228)">
          <rect x="-4.5" y="-20" width="9" height="22" rx="4.5" fill="#F2AE30" />
        </g>
        <circle cx="0" cy="0" r="4.5" fill="#FAF8F4" />
        <circle cx="0" cy="0" r="2" fill="#0F766E" />
      </g>
    </svg>
  )
}

export default function App(): React.ReactElement {
  if (window.location.hash === '#quick-relay') {
    return <QuickRelayPopup />
  }
  return <MainApp />
}

function MainApp(): React.ReactElement {
  const [page, setPage] = useState<Page>('relay')
  const [notebookTab, setNotebookTab] = useState<NotebookTab>('notes')
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(() =>
    readStoredKey(ACTIVE_PROJECT_KEY, LEGACY_ACTIVE_PROJECT_KEY)
  )
  const [connectedCount, setConnectedCount] = useState(0)
  const [toolsNeedAttention, setToolsNeedAttention] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredTheme())
  const [relayMenuOpen, setRelayMenuOpen] = useState(false)
  const [relayBusy, setRelayBusy] = useState(false)
  const [lastTarget, setLastTarget] = useState<string>(() => readLastRelayTarget())
  const [toast, setToast] = useState<{ msg: string; tone: ToastTone } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const relayBtnRef = useRef<HTMLDivElement | null>(null)
  const lastFocusRefreshRef = useRef(0)

  const showToast = useCallback((msg: string, tone: ToastTone = 'success'): void => {
    setToast({ msg, tone })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), tone === 'error' ? 3800 : 2600)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    }
  }, [])

  // Apply stored theme immediately and sync with main-process prefs
  useEffect(() => {
    applyTheme(themeMode)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    const onChange = (): void => {
      if (themeMode === 'system') applyTheme('system')
    }
    mq?.addEventListener('change', onChange)
    return () => mq?.removeEventListener('change', onChange)
  }, [themeMode])

  useEffect(() => {
    void (async () => {
      try {
        const p = await api.prefs.get()
        setThemeMode(p.theme)
        applyTheme(p.theme)
      } catch {
        /* ignore */
      }
    })()
  }, [])

  const applyAgentsSummary = useCallback(
    (s: Awaited<ReturnType<typeof api.agents.status>>): void => {
      setConnectedCount(s.agents.filter((a) => a.installed && a.mcp.configured).length)
      setToolsNeedAttention(
        s.agents.some((a) => a.installed && (Boolean(a.mcp.needsRepair) || Boolean(a.mcp.shadowed)))
      )
    },
    []
  )

  const refreshAgentsSummary = useCallback(async (): Promise<void> => {
    try {
      const s = await api.agents.status()
      applyAgentsSummary(s)
    } catch {
      /* ignore */
    }
  }, [applyAgentsSummary])

  const applyProjectsList = useCallback(
    (list: ProjectRow[]): void => {
      setProjects(list)
      setError(null)
      if (list.length === 0) {
        setActiveId(null)
        localStorage.removeItem(ACTIVE_PROJECT_KEY)
      } else if (!list.some((p) => p.id === activeId)) {
        setActiveId(list[0].id)
        localStorage.setItem(ACTIVE_PROJECT_KEY, list[0].id)
      }
    },
    [activeId]
  )

  const refreshProjects = useCallback(async (): Promise<void> => {
    try {
      const list = await api.projects.list()
      applyProjectsList(list)
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setProjectsLoaded(true)
    }
  }, [applyProjectsList])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await api.projects.list()
        if (cancelled) return
        applyProjectsList(list)
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      } finally {
        if (!cancelled) setProjectsLoaded(true)
      }
    })()
    void (async () => {
      try {
        const s = await api.agents.status()
        if (!cancelled) applyAgentsSummary(s)
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Smoothly refresh summary on window focus (throttled)
  useEffect(() => {
    const onFocus = (): void => {
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 3000) return
      lastFocusRefreshRef.current = now
      void refreshProjects()
      void refreshAgentsSummary()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshProjects, refreshAgentsSummary])

  // Close relay popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!relayMenuOpen) return
    const onDown = (e: MouseEvent): void => {
      if (relayBtnRef.current && !relayBtnRef.current.contains(e.target as Node)) {
        setRelayMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setRelayMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [relayMenuOpen])

  const active = projects.find((p) => p.id === activeId) ?? null
  const selectProject = (id: string): void => {
    if (!id) {
      setActiveId(null)
      localStorage.removeItem(ACTIVE_PROJECT_KEY)
      return
    }
    setActiveId(id)
    localStorage.setItem(ACTIVE_PROJECT_KEY, id)
  }

  const toggleTheme = async (): Promise<void> => {
    const resolved = resolveTheme(themeMode)
    const next: ThemeMode = resolved === 'dark' ? 'light' : 'dark'
    setThemeMode(next)
    applyTheme(next)
    try {
      await api.prefs.save({ theme: next })
    } catch {
      /* ignore */
    }
  }

  const copyQuickRelay = async (targetId?: string): Promise<void> => {
    const resolvedTarget = targetId ?? lastTarget
    setRelayBusy(true)
    setRelayMenuOpen(false)
    try {
      if (targetId) {
        setLastTarget(targetId)
        try {
          localStorage.setItem(LAST_RELAY_TARGET_KEY, targetId)
        } catch {
          /* ignore */
        }
      }
      const res = await api.conv.quickRelay({
        projectId: active?.id,
        targetAgent: resolvedTarget,
        copyToClipboard: true
      })
      if (!res.copied) {
        await api.clipboard.write(res.markdown)
      }
      showToast(`已复制给 ${agentVisual(resolvedTarget).label}，直接粘贴即可接着聊。`)
    } catch (e) {
      showToast(friendlyError(e), 'error')
    } finally {
      setRelayBusy(false)
    }
  }

  const openQuickPopup = async (): Promise<void> => {
    setRelayMenuOpen(false)
    try {
      await api.window.openQuickRelay()
    } catch (e) {
      showToast(friendlyError(e), 'error')
    }
  }

  // Wait for initial project list to settle so onboarding never flashes on launch
  if (!projectsLoaded) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)]">
        <div className="flex items-center gap-2.5 text-sm">
          <BrandMark />
          <span>正在打开…</span>
        </div>
      </div>
    )
  }

  const showOnboarding =
    projects.length === 0 &&
    !readStoredKey(ONBOARDING_DONE_KEY, LEGACY_ONBOARDING_DONE_KEY) &&
    !api.appInfo.isE2E
  if (showOnboarding) {
    return (
      <OnboardingWizard
        onDone={() => {
          localStorage.setItem(ONBOARDING_DONE_KEY, '1')
          void refreshProjects()
          void refreshAgentsSummary()
          setPage('relay')
        }}
      />
    )
  }

  const isDark = resolveTheme(themeMode) === 'dark'

  const primaryNav: Array<{ id: Page; label: string; Icon: typeof MessageSquareText }> = [
    { id: 'relay', label: '接力台', Icon: MessageSquareText },
    { id: 'notebook', label: '项目笔记', Icon: BookOpen },
    { id: 'tools', label: '我的工具', Icon: Plug }
  ]

  return (
    <div className="flex h-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Left Rail */}
      <aside className="flex w-[212px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2.5 px-4 py-4">
          <BrandMark />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
              Agent Switch
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">AI 接力助手</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-2.5 pt-2">
          {primaryNav.map(({ id, label, Icon }) => {
            const activeNav = page === id
            const showDot = id === 'tools' && toolsNeedAttention
            return (
              <button
                key={id}
                onClick={() => setPage(id)}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13.5px] transition-colors ${
                  activeNav
                    ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    activeNav ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                  }`}
                />
                <span className="flex-1 truncate">{label}</span>
                {showDot && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--warning)' }}
                    title="有工具连接需要检查或修复"
                    aria-label="需要检查"
                  />
                )}
              </button>
            )
          })}
        </nav>

        <div className="border-t border-[var(--border)] p-2.5">
          <button
            onClick={() => setPage('settings')}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
              page === 'settings'
                ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Settings
              className={`h-4 w-4 shrink-0 ${
                page === 'settings' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
              }`}
            />
            设置
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-6">
          <div className="flex min-w-0 items-center gap-2">
            {projects.length > 0 && (
              <select
                aria-label="当前项目"
                value={activeId ?? ''}
                onChange={(e) => selectProject(e.target.value)}
                className="max-w-[240px] cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <button
              onClick={() => {
                setNotebookTab('folders')
                setPage('notebook')
              }}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              添加文件夹
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={() => setPage('tools')}
              className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  backgroundColor: toolsNeedAttention
                    ? 'var(--warning)'
                    : connectedCount > 0
                      ? 'var(--success)'
                      : 'var(--border-strong)'
                }}
              />
              <span className="tabular-nums">
                {toolsNeedAttention
                  ? '有工具需要修复'
                  : connectedCount > 0
                    ? `${connectedCount} 个工具已连上`
                    : '还没连上工具'}
              </span>
            </button>

            <button
              onClick={() => void toggleTheme()}
              aria-label={isDark ? '切换到浅色' : '切换到深色'}
              title={isDark ? '切换到浅色纸白' : '切换到深色夜间'}
              className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] p-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            {/* 1-click split button */}
            <div className="relative flex items-stretch" ref={relayBtnRef}>
              <button
                onClick={() => void copyQuickRelay()}
                disabled={relayBusy}
                title={`一键复制进度给 ${agentVisual(lastTarget).label}`}
                className="flex cursor-pointer items-center gap-1.5 rounded-l-xl bg-[var(--accent)] pl-3.5 pr-2.5 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                一键接着聊
              </button>
              <button
                onClick={() => setRelayMenuOpen((v) => !v)}
                disabled={relayBusy}
                aria-label="换个 AI 接着聊"
                aria-expanded={relayMenuOpen}
                title="选择要复制给哪个 AI，或打开快速浮窗"
                className="flex cursor-pointer items-center rounded-r-xl border-l border-white/20 bg-[var(--accent)] px-2 py-2 text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>

              {relayMenuOpen && (
                <div
                  className="as-pop-enter absolute right-0 top-full z-30 mt-2 w-60 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-1.5"
                  style={{ boxShadow: 'var(--shadow-pop)' }}
                >
                  <div className="px-3 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {active ? `带走「${active.name}」进度到：` : '带走最近聊天进度到：'}
                  </div>
                  {AGENT_ORDER.map((id) => {
                    const v = agentVisual(id)
                    const isDefault = id === lastTarget
                    return (
                      <button
                        key={id}
                        onClick={() => void copyQuickRelay(id)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                      >
                        <span className="flex items-center gap-2">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: v.dot }}
                          />
                          <span>复制给 {v.label}</span>
                          {isDefault && (
                            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--accent)]">
                              常用
                            </span>
                          )}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      </button>
                    )
                  })}
                  <div className="my-1 border-t border-[var(--border)]" />
                  <button
                    onClick={() => void openQuickPopup()}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  >
                    <span className="flex items-center gap-2">
                      <ExternalLink className="h-3.5 w-3.5" />
                      打开快速小浮窗
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Page body */}
        <main className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)]">
          {error && (
            <div className="mx-8 mt-4 flex items-center gap-2 rounded-xl bg-[var(--danger-soft)] px-4 py-2.5 text-xs text-[var(--danger)]">
              <CircleAlert className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {page === 'relay' && (
            <RelayPage
              active={active}
              projects={projects}
              onToast={showToast}
              onOpenNotebook={(projectId) => {
                selectProject(projectId)
                setNotebookTab('notes')
                setPage('notebook')
              }}
            />
          )}
          {page === 'notebook' && (
            <NotebookPage
              active={active}
              projects={projects}
              activeId={activeId}
              tab={notebookTab}
              onTabChange={setNotebookTab}
              onChanged={() => void refreshProjects()}
              onSelect={selectProject}
              onToast={showToast}
            />
          )}
          {page === 'tools' && (
            <ToolsPage
              active={active}
              onStatusChanged={() => void refreshAgentsSummary()}
              onToast={showToast}
            />
          )}
          {page === 'settings' && <SettingsPage onThemeChange={setThemeMode} onToast={showToast} />}
        </main>
      </div>

      {/* Gentle Toast */}
      {toast && (
        <div
          role={toast.tone === 'error' ? 'alert' : 'status'}
          className={`as-toast-enter fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium ${
            toast.tone === 'error'
              ? 'border-[var(--danger)]/35 bg-[var(--bg-surface)] text-[var(--danger)]'
              : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
          }`}
          style={{ boxShadow: 'var(--shadow-pop)' }}
        >
          {toast.tone === 'error' ? (
            <CircleAlert className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
          ) : (
            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  )
}
