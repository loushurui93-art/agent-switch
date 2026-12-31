import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Check, CheckCircle2, FolderOpen, Plug, Sparkles } from 'lucide-react'
import { api, type AgentsStatus, type DiscoveredWorkspace } from '../lib/api'
import { AGENT_ORDER, agentVisual, formatRelativeTime, friendlyError } from '../lib/labels'

export default function OnboardingWizard({ onDone }: { onDone: () => void }): React.ReactElement {
  const [step, setStep] = useState<0 | 1>(0)
  const [status, setStatus] = useState<AgentsStatus | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [connectedAny, setConnectedAny] = useState(false)
  const [discovered, setDiscovered] = useState<DiscoveredWorkspace[]>([])
  const [name, setName] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        setStatus(await api.agents.status())
      } catch {
        /* ignore */
      }
    })()
    void (async () => {
      try {
        setDiscovered(await api.conv.discoverWorkspaces(6))
      } catch {
        /* ignore */
      }
    })()
  }, [])

  const orderedAgents = useMemo(() => {
    if (!status) return []
    const orderMap = new Map<string, number>(AGENT_ORDER.map((id, i) => [id, i]))
    return [...status.agents].sort(
      (a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99)
    )
  }, [status])

  const connectAll = async (): Promise<void> => {
    setConnecting(true)
    setError(null)
    setMessage(null)
    try {
      const results = await api.agents.connectAll()
      const okCount = results.filter((r) => r.connected).length
      const failList = results.filter((r) => r.installed && !r.connected)
      setConnectedAny(okCount > 0)
      setStatus(await api.agents.status())
      if (failList.length > 0) {
        setError(`有 ${failList.length} 个工具未能自动连上，稍后可在「我的工具」里单独查看。`)
      } else if (okCount > 0) {
        setMessage(`太好了，已成功连上 ${okCount} 个工具！`)
      } else {
        setMessage('暂时没在电脑上发现常见 AI 工具，你可以先跳过继续体验。')
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setConnecting(false)
    }
  }

  const pickFolder = async (): Promise<void> => {
    const dir = await api.dialog.pickDirectory()
    if (dir) {
      setRootPath(dir)
      if (!name) setName(dir.split(/[\\/]/).pop() || '')
    }
  }

  const createProject = async (projName: string, projPath: string): Promise<void> => {
    if (!projName.trim() || !projPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const p = await api.projects.create({ name: projName.trim(), rootPath: projPath.trim() })
      localStorage.setItem('as.activeProject', p.id)
      localStorage.setItem('as.onboardingDone', '1')
      onDone()
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const skip = (): void => {
    localStorage.setItem('as.onboardingDone', '1')
    onDone()
  }

  return (
    <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] p-8">
      <div
        className="w-full max-w-xl rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-8"
        style={{ boxShadow: 'var(--shadow-pop)' }}
      >
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                欢迎使用 Agent Switch
              </div>
              <div className="text-xs text-[var(--text-muted)]">只需两步，让不同 AI 接力合作</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span
              className={`h-1.5 w-6 rounded-full transition-colors ${
                step === 0 ? 'bg-[var(--accent)]' : 'bg-[var(--accent-soft)]'
              }`}
            />
            <span
              className={`h-1.5 w-6 rounded-full transition-colors ${
                step === 1 ? 'bg-[var(--accent)]' : 'bg-[var(--bg-subtle)]'
              }`}
            />
          </div>
        </div>

        {step === 0 ? (
          <div>
            <h1 className="text-xl font-semibold text-[var(--text-primary)]">
              先连上电脑里的 AI 工具
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              自动帮你把反重力、Codex、DeepSeek、Claude、ZCode 串起来，不会删除你原来的设置。
            </p>

            <div className="mt-5 space-y-2">
              {orderedAgents.map((a) => {
                const v = agentVisual(a.id)
                return (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-4 py-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-md text-[11px] font-semibold"
                        style={{
                          backgroundColor: a.installed ? v.softBg : 'var(--bg-subtle)',
                          color: a.installed ? v.dot : 'var(--text-muted)'
                        }}
                      >
                        {v.monogram}
                      </span>
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        {v.label}
                      </span>
                    </div>
                    {a.mcp.configured ? (
                      <span className="flex items-center gap-1 text-xs font-medium text-[var(--success)]">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已连上
                      </span>
                    ) : a.installed ? (
                      <span className="text-xs text-[var(--warning)]">待连接</span>
                    ) : (
                      <span className="text-xs text-[var(--text-muted)]">未安装</span>
                    )}
                  </div>
                )
              })}
            </div>

            {message && (
              <div className="mt-4 flex items-center gap-2 rounded-lg bg-[var(--success-soft)] px-3 py-2 text-xs text-[var(--success)]">
                <Check className="h-4 w-4 shrink-0" />
                {message}
              </div>
            )}
            {error && (
              <div className="mt-4 rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                {error}
              </div>
            )}

            <div className="mt-6 flex items-center gap-3">
              <button
                onClick={() => void connectAll()}
                disabled={connecting}
                className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Plug className="h-4 w-4" />
                {connecting ? '正在连接…' : connectedAny ? '重新一键连接' : '一键全部连上'}
              </button>
              <button
                onClick={() => setStep(1)}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                下一步
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div>
            <h1 className="text-xl font-semibold text-[var(--text-primary)]">
              添加一个常用项目文件夹
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              这样软件就能把同一个项目的聊天、待办和说明整理在一起。你也可以稍后再添加。
            </p>

            {discovered.length > 0 && (
              <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] p-3">
                <div className="mb-2 text-xs font-medium text-[var(--text-muted)]">
                  发现你最近用过的文件夹，点一下直接添加：
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {discovered.map((ws) => (
                    <button
                      key={ws.path}
                      type="button"
                      disabled={busy}
                      onClick={() => void createProject(ws.name, ws.path)}
                      title={ws.path}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/40 disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                          {ws.name}
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-muted)]">
                          {ws.count} 条聊天
                          {ws.lastUpdatedAt ? ` · ${formatRelativeTime(ws.lastUpdatedAt)}` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] font-medium text-[var(--accent)]">
                        添加
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 space-y-3">
              <div className="flex gap-2">
                <input
                  value={rootPath}
                  onChange={(e) => setRootPath(e.target.value)}
                  placeholder="点击右侧选择文件夹…"
                  readOnly
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                />
                <button
                  type="button"
                  onClick={() => void pickFolder()}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <FolderOpen className="h-4 w-4" />
                  选择
                </button>
              </div>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="给它起个好记的名字"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
              />
            </div>

            {error && (
              <div className="mt-4 rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                {error}
              </div>
            )}

            <div className="mt-6 flex items-center gap-3">
              <button
                onClick={() => void createProject(name, rootPath)}
                disabled={busy || !name.trim() || !rootPath.trim()}
                className="flex-1 cursor-pointer rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                {busy ? '添加中…' : '添加并进入软件'}
              </button>
              <button
                onClick={skip}
                className="cursor-pointer rounded-xl px-4 py-2.5 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                稍后再加
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
