/**
 * Plain-Chinese labels and calm visual tokens shared across the entire UI.
 * Keeps every visible screen free of technical jargon while mapping cleanly to
 * the underlying agent IDs.
 */

export interface AgentVisual {
  id: string
  label: string
  dot: string
  softBg: string
  text: string
}

export const AGENT_ORDER = [
  'antigravity',
  'codex',
  'deepseek-harness',
  'claude-code',
  'zcode'
] as const

export const AGENT_VISUALS: Record<string, AgentVisual> = {
  antigravity: {
    id: 'antigravity',
    label: '反重力',
    dot: '#d97706',
    softBg: 'var(--badge-agy-bg)',
    text: 'var(--badge-agy-text)'
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    dot: '#0284c7',
    softBg: 'var(--badge-codex-bg)',
    text: 'var(--badge-codex-text)'
  },
  'deepseek-harness': {
    id: 'deepseek-harness',
    label: 'DeepSeek',
    dot: '#0891b2',
    softBg: 'var(--badge-dsh-bg)',
    text: 'var(--badge-dsh-text)'
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude',
    dot: '#7c3aed',
    softBg: 'var(--badge-claude-bg)',
    text: 'var(--badge-claude-text)'
  },
  zcode: {
    id: 'zcode',
    label: 'ZCode',
    dot: '#0f766e',
    softBg: 'var(--badge-zcode-bg)',
    text: 'var(--badge-zcode-text)'
  }
}

export function agentVisual(agentId: string): AgentVisual {
  return (
    AGENT_VISUALS[agentId] ?? {
      id: agentId,
      label: agentId || '未知工具',
      dot: '#78716c',
      softBg: 'rgba(120, 113, 108, 0.14)',
      text: 'var(--text-secondary)'
    }
  )
}

export function agentLabel(agentId: string): string {
  return agentVisual(agentId).label
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!ms) return ''
  const now = Date.now()
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const d = new Date(ms)
  const today = new Date(now)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const isSameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  if (isSameDay) return `今天 ${hm}`
  const yesterday = new Date(now - 86_400_000)
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${hm}`
  const diffDays = Math.floor(diffSec / 86_400)
  if (diffDays < 7) return `${diffDays} 天前`
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/VERSION_CONFLICT/i.test(raw)) {
    return '这份内容刚刚在别处被修改过，请点「刷新」后再试。'
  }
  if (/not valid JSON/i.test(raw)) {
    return '这个工具原来的设置文件有点损坏，为安全起见没有改动它。'
  }
  if (/not found/i.test(raw)) {
    return '没有找到对应的记录，可能已被移动或删除。'
  }
  if (/INVALID_INPUT/i.test(raw)) {
    return raw.replace(/^INVALID_INPUT:\s*/i, '')
  }
  return raw
}
