import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Plug,
  RefreshCw,
  ShieldCheck,
  Unplug,
  Wrench,
  X
} from 'lucide-react'
import type { ProjectRow } from '@agent-switch/core'
import { api, type AgentsStatus, type DoctorFinding, type WritePlan } from '../lib/api'
import { AGENT_ORDER, agentVisual, friendlyError, sanitizePlainText } from '../lib/labels'
import type { ToastTone } from '../App'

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
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const [status, setStatus] = useState<AgentsStatus | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [connectingAll, setConnectingAll] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const [checking, setChecking] = useState(false)
  const [health, setHealth] = useState<Record<string, DoctorFinding>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null)
  const [diffPreview, setDiffPreview] = useState<{ title: string; plan: WritePlan } | null>(null)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const activeId = active?.id
  const refresh = useCallback(async (): Promise<void> => {
    try {
      const s = await api.agents.status(activeId)
      setStatus(s)
      onStatusChanged()
    } catch (e) {
      setError(friendlyError(e))
    }
  }, [activeId, onStatusChanged])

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
  }, [active?.id])

  // Esc closes preview modal
  useEffect(() => {
    if (!diffPreview) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDiffPreview(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [diffPreview])

  const orderedAgents = useMemo(() => {
    if (!status) return []
    const orderMap = new Map<string, number>(AGENT_ORDER.map((id, i) => [id, i]))
    return [...status.agents].sort(
      (a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99)
    )
  }, [status])

  const rescan = async (): Promise<void> => {
    setRescanning(true)
    setError(null)
    try {
      const s = await api.agents.status(active?.id)
      setStatus(s)
      onStatusChanged()
      const found = s.agents.filter((a) => a.installed).length
      onToast(
        found > 0
          ? `已重新扫描，检测到 ${found} 个已安装的 AI 工具。`
          : '暂未检测到已安装的 AI 工具。'
      )
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setRescanning(false)
    }
  }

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

  const repairOne = async (agentId: string, label: string): Promise<void> => {
    setBusyId(agentId)
    setError(null)
    try {
      const res = await api.doctor.fix({ agentId })
      await refresh()
      if (res.fixed) {
        onToast(`已修复 ${label} 的连接。`)
      } else {
        await connectOne(agentId, label)
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusyId(null)
    }
  }

  const disconnectOne = async (agentId: string, label: string): Promise<void> => {
    setBusyId(agentId)
    setError(null)
    try {
      const res = await api.agents.disconnect(agentId)
      setConfirmDisconnectId(null)
      await refresh()
      if (res.removed) {
        onToast(`已断开 ${label}（原有其他设置都保留着）。`)
      } else {
        onToast(sanitizePlainText(res.detail ?? `${label} 当前本来就没有连接。`))
      }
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
          `${failed.map((f) => agentVisual(f.id).label).join('、')} 没能自动连上：${sanitizePlainText(failed[0].error ?? '请查看高级详情')}`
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
      const conn = findings.filter((f) => /连通|连接/.test(f.group))
      const next: Record<string, DoctorFinding> = {}
      if (status) {
        for (const a of status.agents) {
          const hit = conn.find((f) => f.agentId === a.id || f.name.startsWith(`${a.displayName} `))
          if (hit) next[a.id] = hit
        }
      }
      setHealth(next)
      if (conn.length === 0) {
        onToast('目前还没有已连上的工具，可以先点「一键连上全部」。')
      } else {
        const okCount = conn.filter((f) => f.status === 'ok').length
        onToast(`检查完成：${okCount} / ${conn.length} 个工具连接正常。`)
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setChecking(false)
    }
  }

  const copyPath = async (pathText: string): Promise<void> => {
    try {
      await api.clipboard.write(pathText)
      setCopiedPath(pathText)
      onToast('已复制文件路径。')
      setTimeout(() => setCopiedPath((cur) => (cur === pathText ? null : cur)), 1800)
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const installedCount = orderedAgents.filter((a) => a.installed).length
  const connectedCount = orderedAgents.filter((a) => a.installed && a.mcp.configured).length
  const rulesReady = orderedAgents.some((a) => a.installed && a.rulesWritten)

  return (
    <div className="mx-auto max-w-4xl px-8 py-7">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">我的 AI 工具</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            只需点一次连上，以后在哪个工具里聊天，进度都会自动汇总到这里。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => void rescan()}
            disabled={rescanning}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? 'animate-spin' : ''}`} />
            重新扫描
          </button>
          <button
            onClick={() => void checkAll()}
            disabled={checking || installedCount === 0}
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

      {/* Honest status summary banner */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-5 py-3.5 text-sm">
        <div className="flex items-center gap-2.5 text-[var(--text-secondary)]">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{
              backgroundColor:
                installedCount === 0
                  ? 'var(--border-strong)'
                  : connectedCount > 0
                    ? 'var(--success)'
                    : 'var(--warning)'
            }}
          />
          {installedCount === 0 ? (
            <span className="font-medium text-[var(--text-primary)]">
              暂未检测到已安装的 AI 工具
            </span>
          ) : (
            <span>
              电脑里已发现{' '}
              <strong className="tabular-nums text-[var(--text-primary)]">{installedCount}</strong>{' '}
              个工具，已连上{' '}
              <strong className="tabular-nums text-[var(--text-primary)]">{connectedCount}</strong>{' '}
              个
            </span>
          )}
        </div>

        {installedCount === 0 ? (
          <button
            onClick={() => void rescan()}
            disabled={rescanning}
            className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            重新扫描
          </button>
        ) : active ? (
          <span
            className={`text-xs ${!rulesReady ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'}`}
          >
            {!rulesReady
              ? `「${active.name}」还没写入项目引导，点「一键连上全部」即可让 AI 自动读到项目笔记`
              : `「${active.name}」项目引导已就绪`}
          </span>
        ) : null}
      </div>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-xl bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]">
          <CircleAlert className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="space-y-3">
        {orderedAgents.map((a) => {
          const v = agentVisual(a.id)
          const h = health[a.id]
          const isOpen = !!expanded[a.id]
          const isBusy = busyId === a.id
          const confirmingDisconnect = confirmDisconnectId === a.id
          const hasIssue =
            a.installed &&
            (Boolean(a.mcp.needsRepair) ||
              Boolean(a.mcp.shadowed) ||
              h?.status === 'fail' ||
              h?.status === 'warn')
          const needsConnect = a.installed && !a.mcp.configured
          const detailWarning = a.installed && a.mcp.detail ? sanitizePlainText(a.mcp.detail) : null

          return (
            <div
              key={a.id}
              className={`rounded-2xl border bg-[var(--bg-surface)] p-5 transition-colors ${
                hasIssue
                  ? 'border-[var(--warning)]/45'
                  : 'border-[var(--border)] hover:border-[var(--border-strong)]'
              }`}
              style={{ boxShadow: 'var(--shadow-card)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold tracking-tight"
                    style={{
                      backgroundColor: a.installed ? v.softBg : 'var(--bg-subtle)',
                      color: a.installed ? v.dot : 'var(--text-muted)'
                    }}
                  >
                    {v.monogram}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                        {v.label}
                      </span>
                      {hasIssue ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                          <CircleAlert className="h-3 w-3" />
                          {a.mcp.shadowed
                            ? '设置被其他位置覆盖'
                            : a.mcp.needsRepair
                              ? '需要修复'
                              : '连接有异常'}
                        </span>
                      ) : a.mcp.configured ? (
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
                        ? '安装后点右上角「重新扫描」即可自动识别。'
                        : hasIssue
                          ? a.mcp.shadowed
                            ? '有一份重复的设置挡住了自动连接，点右侧「一键修复」即可恢复。'
                            : detailWarning ||
                              '检测到连接配置有点旧或失效，点右侧「一键修复」即可解决。'
                          : a.mcp.configured
                            ? h
                              ? h.status === 'ok'
                                ? '刚刚检查过，连接非常顺畅。'
                                : '连接好像有点问题，点右侧「重新连接」试试。'
                              : '已就绪，可以直接让它接着之前的进度工作。'
                            : detailWarning || '点一下右侧按钮，1 秒自动完成设置并备份原文件。'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {a.installed && hasIssue && (
                    <button
                      disabled={isBusy}
                      onClick={() => void repairOne(a.id, v.label)}
                      className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--warning)] px-4 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {isBusy ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wrench className="h-3.5 w-3.5" />
                      )}
                      一键修复
                    </button>
                  )}

                  {a.installed && !hasIssue && (
                    <button
                      disabled={isBusy}
                      onClick={() => void connectOne(a.id, v.label)}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                        needsConnect
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                          : 'border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {isBusy ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plug className="h-3.5 w-3.5" />
                      )}
                      {a.mcp.configured ? '重新连接' : '一键连上'}
                    </button>
                  )}

                  {a.installed &&
                    a.mcp.configured &&
                    (confirmingDisconnect ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          disabled={isBusy}
                          onClick={() => void disconnectOne(a.id, v.label)}
                          className="cursor-pointer rounded-xl bg-[var(--danger)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
                        >
                          确认断开
                        </button>
                        <button
                          onClick={() => setConfirmDisconnectId(null)}
                          className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        disabled={isBusy}
                        onClick={() => setConfirmDisconnectId(a.id)}
                        className="flex cursor-pointer items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--danger)]/40 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        断开连接
                      </button>
                    ))}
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
                  查看高级设置详情
                </button>
                {isOpen && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[11px] text-[var(--text-secondary)]">
                    <span className="min-w-0 flex-1 truncate font-mono" title={a.mcp.path}>
                      {a.mcp.path}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        onClick={() => void copyPath(a.mcp.path)}
                        className="flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        {copiedPath === a.mcp.path ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--accent)]" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制路径
                          </>
                        )}
                      </button>
                      {a.installed && (
                        <button
                          onClick={async () => {
                            try {
                              const plan = await api.agents.planMcp(a.id, active?.id)
                              setDiffPreview({ title: `${v.label} 设置变化预览`, plan })
                            } catch (e) {
                              setError(friendlyError(e))
                            }
                          }}
                          className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          预览设置改动
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {diffPreview && (
        <div
          className="as-backdrop-enter fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]"
          onClick={() => setDiffPreview(null)}
        >
          <div
            className="as-pop-enter flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)]"
            style={{ boxShadow: 'var(--shadow-pop)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  {diffPreview.title}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {diffPreview.plan.target}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  onClick={() => void copyPath(diffPreview.plan.target)}
                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedPath === diffPreview.plan.target ? (
                    <>
                      <Check className="h-3 w-3 text-[var(--accent)]" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制路径
                    </>
                  )}
                </button>
                <button
                  onClick={() => setDiffPreview(null)}
                  aria-label="关闭"
                  className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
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
