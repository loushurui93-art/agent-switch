/**
 * Plain-Chinese labels and calm visual tokens shared across the entire UI.
 * Keeps every visible screen free of technical jargon while mapping cleanly to
 * the underlying agent IDs.
 */

import type { UserMemoryCategory } from '@agent-switch/shared'

export interface AgentVisual {
  id: string
  label: string
  monogram: string
  dot: string
  softBg: string
  text: string
}

export const AGENT_ORDER = [
  'antigravity',
  'codex',
  'deepseek-harness',
  'claude-code',
  'zcode',
  'kimi-code'
] as const

export const AGENT_VISUALS: Record<string, AgentVisual> = {
  antigravity: {
    id: 'antigravity',
    label: '反重力',
    monogram: '反',
    dot: '#d97706',
    softBg: 'var(--badge-agy-bg)',
    text: 'var(--badge-agy-text)'
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    monogram: 'Cx',
    dot: '#0284c7',
    softBg: 'var(--badge-codex-bg)',
    text: 'var(--badge-codex-text)'
  },
  'deepseek-harness': {
    id: 'deepseek-harness',
    label: 'DeepSeek',
    monogram: 'DS',
    dot: '#0891b2',
    softBg: 'var(--badge-dsh-bg)',
    text: 'var(--badge-dsh-text)'
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude',
    monogram: 'Cl',
    dot: '#7c3aed',
    softBg: 'var(--badge-claude-bg)',
    text: 'var(--badge-claude-text)'
  },
  zcode: {
    id: 'zcode',
    label: 'ZCode',
    monogram: 'Z',
    dot: '#0f766e',
    softBg: 'var(--badge-zcode-bg)',
    text: 'var(--badge-zcode-text)'
  },
  'kimi-code': {
    id: 'kimi-code',
    label: 'Kimi Code',
    monogram: 'Ki',
    dot: '#e11d48',
    softBg: 'var(--badge-kimi-bg)',
    text: 'var(--badge-kimi-text)'
  }
}

export const USER_MEMORY_CATEGORY_LABELS: Record<UserMemoryCategory, string> = {
  coding: '写代码习惯',
  communication: '沟通方式',
  tools: '常用工具',
  workflow: '做事偏好',
  other: '其他习惯'
}

export interface UserMemoryPreset {
  category: UserMemoryCategory
  title: string
  content: string
}

export const USER_MEMORY_PRESETS: UserMemoryPreset[] = [
  {
    category: 'communication',
    title: '回复尽量简短直接',
    content: '回复尽量简短直接，先说结论，再补充必要的步骤或原因。'
  },
  {
    category: 'communication',
    title: '默认使用中文沟通',
    content: '默认使用简体中文沟通和写说明，代码或专有名词可以保留英文。'
  },
  {
    category: 'coding',
    title: '代码保持最小改动',
    content: '修改代码时保持最小改动，不要顺手重构无关的地方。'
  },
  {
    category: 'workflow',
    title: '改完后顺手跑测试',
    content: '改动完成后顺手运行相关检查或测试，并简洁说明结果。'
  },
  {
    category: 'tools',
    title: '使用 pnpm 管理依赖',
    content: '安装依赖和运行项目命令时优先使用 pnpm。'
  },
  {
    category: 'workflow',
    title: '不要擅自删除原有文件',
    content: '不要擅自删除或覆盖原有文件和记录，确有必要时先询问。'
  }
]

export function agentVisual(agentId: string): AgentVisual {
  return (
    AGENT_VISUALS[agentId] ?? {
      id: agentId,
      label: agentId || '未知工具',
      monogram: (agentId || '?').slice(0, 2),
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

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`
}

export function formatBackupDate(mtimeMs: number | null | undefined): string {
  if (!mtimeMs || !Number.isFinite(mtimeMs)) return ''
  const d = new Date(mtimeMs)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function sanitizePlainText(text: string): string {
  return text
    .replace(/\bMCP\b/gi, '连接')
    .replace(/\bstdio\b/gi, '本地通道')
    .replace(/\bSQLite\b/gi, '本地记录库')
    .replace(/\bFTS5\b/gi, '搜索索引')
    .replace(/\bJSON\b/gi, '设置文件')
    .replace(/\bTOML\b/gi, '设置文件')
    .replace(/\bYAML\b/gi, '设置文件')
    .replace(/\bcwd\b/gi, '文件夹')
    .replace(/\bdaemon\b/gi, '后台服务')
    .replace(/\bIPC\b/gi, '内部通信')
    .replace(/握手/g, '连通检查')
}

export function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/VERSION_CONFLICT/i.test(raw)) {
    return '这份内容刚刚在别处被修改过，请点「载入最新版本」后再试。'
  }
  if (/not valid JSON/i.test(raw)) {
    return '这个工具原来的设置文件有点损坏，为安全起见没有改动它。'
  }
  if (/not found/i.test(raw)) {
    return '没有找到对应的记录，可能已被移动或删除。'
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(raw)) {
    return '网络好像不太顺畅，请稍后再试或手动打开下载页面。'
  }
  if (/EPERM|EACCES|permission/i.test(raw)) {
    return '没有权限改动这个文件，请确认它没有被其他程序占用。'
  }
  if (/shortcut/i.test(raw) && /register|conflict|occupied/i.test(raw)) {
    return '这个快捷键已经被其他软件占用了，换一个试试吧。'
  }
  if (/INVALID_INPUT/i.test(raw)) {
    return sanitizePlainText(raw.replace(/^INVALID_INPUT:\s*/i, ''))
  }
  return sanitizePlainText(raw)
}
