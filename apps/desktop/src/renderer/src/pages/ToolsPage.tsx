import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Plug,
  RefreshCw,
  ShieldCheck
} from 'lucide-react'
import type { ProjectRow } from '@cross-agent-sync/core'
import { api, type AgentsStatus, type DoctorFinding, type WritePlan } from '../lib/api'
import { agentVisual, friendlyError } from '../lib/labels'

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export default function ToolsPage({
  active,
  onStatusChanged,
  onToast
}: {
  active: ProjectRow | null
  onStatusChanged: () => void
  onToast: (msg: string) => void
}): React.ReactElement {
  const [status, setStatus] = useState<AgentsStatus | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [connectingAll, setConnectingAll] = useState(false)
  const [checking, setChecking] = useState(false)
  const [health, setHealth] = useState<Record<string, DoctorFinding>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [diffPreview, setDiffPreview] = useState<{ title: string; plan: WritePlan } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = async (): Promise<void> => {
    try {
      const s = await api.agents.status(active?.id)
      setStatus(s)
      onStatusChanged()
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const s = await api.agents.status(active?.id)
        if (!cancelled) setStatus(s)
      } catch (e) {
        if (!cancelled) setError(friendlyError(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active])

  const connectOne = async (agentId: string, label: string): Promise<void> => {
    setBusyId(agentId)
    setError(null)
    try {
      const plan = await api.agents.planMcp(agentId, active?.id)
      await api.agents.applyMcp(agentId, await sha256Hex(plan.next), active?.id)
      if (active) {
        const sharedPlan = await api.agents.planRules(active.id)
        await api.agents.applyRules(active.id, await sha256Hex(sharedPlan.next))
        if (agentId === 'claude-code') {
          const claudePlan = await api.agents.planRules(active.id, 'claude-code')
          await api.agents.applyRules(active.id, await sha256Hex(claudePlan.next), 'claude-code')
        }
      }
      await refresh()
      onToast(`已连上 ${label}，原有配置已自动备份。`)
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusyId(null)
    }
  }

  const connectAll = async (): Promise<void> => {
    setConnectingAll(true)
    setError(null)
    try {
      const res = await api.agents.connectAll(active?.id)
      const okCount = res.filter((r) => r.connected).length
      const failed = res.filter((r) => r.installed && !r.connected)
      await refresh()
      if (failed.length > 0) {
        setError(
          `${failed.map((f) => agentVisual(f.id).label).join('、')} 没能自动连上：${failed[0].error ?? '请查看高级详情'}`
        )
      } else {
        onToast(`已一键连上 ${okCount} 个工具。`)
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setConnectingAll(false)
    }
  }

  const checkAll = async (): Promise<void> => {
    setChecking(true)
    setError(null)
    try {
      const findings = await api.doctor.run()
      const conn = findings.filter((f) => f.group === 'MCP 连通')
      const next: Record<string, DoctorFinding> = {}
      if (status) {
        for (const a of status.agents) {
          const hit = conn.find((f) => f.name.startsWith(`${a.displayName} `))
          if (hit) next[a.id] = hit
        }
      }
      setHealth(next)
      if (conn.length === 0) {
        onToast('目前还没有已连上的工具，可以先点「一键连上全部」。')
      } else {
        const okCount = conn.filter((f) => f.status === 'ok').length
        onToast(`检查完成：${okCount} / ${conn.length} 个工具通信正常。`)
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setChecking(false)
    }
  }

  const installedCount = status?.agents.filter((a) => a.installed).length ?? 0
  const connectedCount = status?.agents.filter((a) => a.installed && a.mcp.configured).length ?? 0
  const rulesReady = status?.agents.some((a) => a.installed && a.rulesWritten) ?? false

  return (
    <div className="mx-auto max-w-4xl px-8 py-7">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">我的 AI 工具</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            只需点一次连上，以后在哪个工具里聊天，进度都会自动汇总到这里。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void checkAll()}
            disabled={checking}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {checking ? '检查中…' : '检查连接状态'}
          </button>
          <button
            onClick={() => void connectAll()}
            disabled={connectingAll || installedCount === 0}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Plug className="h-3.5 w-3.5" />
            {connectingAll ? '正在连接…' : '一键连上全部'}
          </button>
        </div>
      </div>

      <div className="mb-5 flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-5 py-3.5 text-sm">
        <div className="flex items-center gap-2.5 text-[var(--text-secondary)]">
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{
              backgroundColor: connectedCount > 0 ? 'var(--success)' : 'var(--border-strong)'
            }}
          />
          <span>
            电脑里已发现{' '}
            <strong className="tabular-nums text-[var(--text-primary)]">{installedCount}</strong>{' '}
            个工具，已连上{' '}
            <strong className="tabular-nums text-[var(--text-primary)]">{connectedCount}</strong> 个
          </span>
        </div>
        {active && (
          <span
            className={`text-xs ${
              installedCount > 0 && !rulesReady
                ? 'text-[var(--warning)]'
                : 'text-[var(--text-muted)]'
            }`}
          >
            {installedCount > 0 && !rulesReady
              ? `「${active.name}」还没写入项目引导，点「一键连上全部」即可让 AI 自动读到项目笔记`
              : `「${active.name}」项目引导已就绪`}
          </span>
        )}
      </div>

      {error && (
        <div className="mb-4 rounded-xl bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      <div className="space-y-3">
        {status?.agents.map((a) => {
          const v = agentVisual(a.id)
          const h = health[a.id]
          const isOpen = !!expanded[a.id]
          const needsRepair = a.installed && !a.mcp.configured
          return (
            <div
              key={a.id}
              className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5 transition-colors hover:border-[var(--border-strong)]"
              style={{ boxShadow: 'var(--shadow-card)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div
                    className="flex h-10 w-10 items-center justify-center rounded-xl text-sm font-semibold"
                    style={{ backgroundColor: v.softBg, color: v.dot }}
                  >
                    {v.label.slice(0, 1)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                        {v.label}
                      </span>
                      {a.mcp.configured ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          已连上
                        </span>
                      ) : a.installed ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                          <CircleAlert className="h-3 w-3" />
                          还没连上
                        </span>
                      ) : (
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                          电脑上没装
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-[var(--text-muted)]">
                      {!a.installed
                        ? '安装后重启本软件即可自动识别。'
                        : a.mcp.configured
                          ? h
                            ? h.status === 'ok'
                              ? '刚刚测试过，连接非常顺畅。'
                              : '连接好像有点问题，点右侧「重新连接」试试。'
                            : '已就绪，可以直接让它接着之前的进度工作。'
                          : '点一下右侧按钮，1 秒自动完成设置并备份原文件。'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {a.installed && (
                    <button
                      disabled={busyId === a.id}
                      onClick={() => void connectOne(a.id, v.label)}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                        needsRepair
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                          : 'border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {busyId === a.id ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plug className="h-3.5 w-3.5" />
                      )}
                      {a.mcp.configured ? '重新连接' : '一键连上'}
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-3.5 border-t border-[var(--border)] pt-2.5">
                <button
                  onClick={() => setExpanded((prev) => ({ ...prev, [a.id]: !prev[a.id] }))}
                  className="flex cursor-pointer items-center gap-1 text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
                >
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  查看高级配置详情
                </button>
                {isOpen && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[11px] text-[var(--text-secondary)]">
                    <span className="truncate font-mono" title={a.mcp.path}>
                      {a.mcp.path}
                    </span>
                    {a.installed && (
                      <button
                        onClick={async () => {
                          try {
                            const plan = await api.agents.planMcp(a.id, active?.id)
                            setDiffPreview({ title: `${v.label} 配置变化预览`, plan })
                          } catch (e) {
                            setError(friendlyError(e))
                          }
                        }}
                        className="shrink-0 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        预览配置改动
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {diffPreview && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]"
          onClick={() => setDiffPreview(null)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]"
            style={{ boxShadow: 'var(--shadow-pop)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-[var(--border)] px-5 py-4">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {diffPreview.title}
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                {diffPreview.plan.target}
              </div>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-4 font-mono text-xs leading-relaxed text-[var(--text-secondary)]">
              {diffPreview.plan.next}
            </pre>
            <div className="flex justify-end border-t border-[var(--border)] px-5 py-3">
              <button
                onClick={() => setDiffPreview(null)}
                className="cursor-pointer rounded-xl bg-[var(--bg-subtle)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
