/**
 * Global cross-project user memory (v1.1.0). Stores stable user preferences
 * (coding style, communication habits, tool preferences, workflow rules) that
 * are automatically injected into Work Briefings across all projects.
 */

import { randomUUID } from 'node:crypto'
import type { Db } from '@agent-switch/database'
import {
  appError,
  nowIso,
  USER_MEMORY_CATEGORIES,
  type UserMemoryCategory
} from '@agent-switch/shared'

export interface UserMemoryRow {
  id: string
  category: UserMemoryCategory
  key: string | null
  title: string | null
  content: string
  enabled: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface ListUserMemoriesOptions {
  enabledOnly?: boolean
  category?: UserMemoryCategory
}

export interface SaveUserMemoryInput {
  id?: string
  category: UserMemoryCategory
  key?: string | null
  title?: string | null
  content: string
  enabled?: boolean
  sortOrder?: number
}

interface RawUserMemoryRow {
  id: string
  category: string
  key: string | null
  title: string | null
  content: string
  enabled: number
  sortOrder: number
  createdAt: string
  updatedAt: string
}

const USER_MEMORY_SELECT =
  'SELECT id, category, key, title, content, enabled, sort_order AS "sortOrder", ' +
  'created_at AS "createdAt", updated_at AS "updatedAt" FROM user_memories'

const CATEGORY_LABELS: Record<UserMemoryCategory, string> = {
  coding: '编码规范',
  communication: '沟通偏好',
  tools: '工具与环境',
  workflow: '工作流偏好',
  other: '其他偏好'
}

function toRow(raw: RawUserMemoryRow): UserMemoryRow {
  const category = (USER_MEMORY_CATEGORIES as readonly string[]).includes(raw.category)
    ? (raw.category as UserMemoryCategory)
    : 'other'
  return {
    id: raw.id,
    category,
    key: raw.key,
    title: raw.title,
    content: raw.content,
    enabled: raw.enabled !== 0,
    sortOrder: raw.sortOrder,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt
  }
}

export function listUserMemories(
  db: Db,
  opts: ListUserMemoriesOptions = {}
): UserMemoryRow[] {
  const where: string[] = []
  const params: Array<string | number> = []
  if (opts.enabledOnly) {
    where.push('enabled = 1')
  }
  if (opts.category) {
    where.push('category = ?')
    params.push(opts.category)
  }
  const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
  const rows = db.all<RawUserMemoryRow>(
    `${USER_MEMORY_SELECT}${clause} ORDER BY sort_order ASC, updated_at DESC`,
    params
  )
  return rows.map(toRow)
}

export function saveUserMemory(db: Db, input: SaveUserMemoryInput): UserMemoryRow {
  if (!(USER_MEMORY_CATEGORIES as readonly string[]).includes(input.category)) {
    throw appError('INVALID_INPUT', `invalid memory category: ${input.category}`)
  }
  const content = input.content.trim()
  if (!content) {
    throw appError('INVALID_INPUT', 'memory content is required')
  }
  const key = input.key !== undefined ? input.key?.trim() || null : undefined
  const title = input.title !== undefined ? input.title?.trim() || null : undefined
  const now = nowIso()

  const existing = input.id
    ? db.get<RawUserMemoryRow>(`${USER_MEMORY_SELECT} WHERE id = ?`, [input.id])
    : undefined

  if (existing) {
    const enabled =
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled
    const sortOrder =
      input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder
    db.run(
      'UPDATE user_memories SET category = ?, key = ?, title = ?, content = ?, ' +
        'enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?',
      [
        input.category,
        key !== undefined ? key : existing.key,
        title !== undefined ? title : existing.title,
        content,
        enabled,
        sortOrder,
        now,
        existing.id
      ]
    )
    const updated = db.get<RawUserMemoryRow>(`${USER_MEMORY_SELECT} WHERE id = ?`, [
      existing.id
    ])
    return toRow(updated as RawUserMemoryRow)
  }

  const id = input.id?.trim() || randomUUID()
  const enabled = input.enabled === false ? 0 : 1
  const sortOrder = input.sortOrder ?? 0
  db.run(
    'INSERT INTO user_memories (id, category, key, title, content, enabled, sort_order, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      input.category,
      key ?? null,
      title ?? null,
      content,
      enabled,
      sortOrder,
      now,
      now
    ]
  )
  const created = db.get<RawUserMemoryRow>(`${USER_MEMORY_SELECT} WHERE id = ?`, [id])
  return toRow(created as RawUserMemoryRow)
}

export function deleteUserMemory(db: Db, id: string): boolean {
  const trimmed = id.trim()
  if (!trimmed) throw appError('INVALID_INPUT', 'memory id is required')
  const res = db.run('DELETE FROM user_memories WHERE id = ?', [trimmed])
  return Number(res.changes) > 0
}

export function formatUserMemoryMarkdown(memories: UserMemoryRow[]): string {
  const active = memories.filter((m) => m.enabled && m.content.trim().length > 0)
  if (active.length === 0) return ''

  const grouped = new Map<UserMemoryCategory, UserMemoryRow[]>()
  for (const cat of USER_MEMORY_CATEGORIES) {
    grouped.set(cat, [])
  }
  for (const m of active) {
    const cat = (USER_MEMORY_CATEGORIES as readonly string[]).includes(m.category)
      ? m.category
      : 'other'
    grouped.get(cat)!.push(m)
  }

  const sections: string[] = []
  for (const cat of USER_MEMORY_CATEGORIES) {
    const items = grouped.get(cat)!
    if (items.length === 0) continue
    sections.push(`### ${CATEGORY_LABELS[cat]}`)
    for (const item of items) {
      const label = item.title?.trim() || item.key?.trim()
      const body = item.content.trim()
      sections.push(label ? `- **${label}**：${body}` : `- ${body}`)
    }
    sections.push('')
  }

  return sections.join('\n').trim()
}
