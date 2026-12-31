/**
 * ZCode conversation source — reads `~/.zcode/cli/db/db.sqlite` strictly
 * read-only. Ported from the frozen agentsync project's reverse-engineered
 * reader (docs/FORMAT-zcode.md): semantics.origin=real_user filters out
 * injected context; parts ordered by sequence.
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { NormalizedConversation, NormalizedMessage, NormalizedPart, SourceSummary } from '../model'
import { makeTitle, normalizePath } from './codex'

export function listZcodeSessions(dbPath: string, cwd?: string): SourceSummary[] {
  if (!existsSync(dbPath)) return []
  const sqlite = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const SELECT_LIST =
      "SELECT id, COALESCE(title, '') AS title, COALESCE(path, COALESCE(directory, '')) AS cwd, " +
      'COALESCE(time_updated, time_created, 0) AS updated FROM session '
    const rows = cwd
      ? sqlite
          .prepare(
            SELECT_LIST +
              'WHERE time_deleted IS NULL AND parent_id IS NULL AND cwd = ? ORDER BY updated DESC'
          )
          .all(cwd)
      : sqlite
          .prepare(
            SELECT_LIST + 'WHERE time_deleted IS NULL AND parent_id IS NULL ORDER BY updated DESC'
          )
          .all()
    return (rows as Array<Record<string, unknown>>).map((r) => ({
      externalId: String(r.id),
      title: String(r.title ?? ''),
      sourcePath: dbPath,
      cwd: String(r.cwd ?? ''),
      updatedAt: Number(r.updated ?? 0)
    }))
  } finally {
    sqlite.close()
  }
}

export function loadZcodeSession(dbPath: string, sessionId: string): NormalizedConversation {
  const sqlite = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const session = sqlite
      .prepare(
        "SELECT id, COALESCE(title, '') AS title, COALESCE(path, COALESCE(directory, '')) AS cwd, " +
          'COALESCE(time_created, 0) AS started, COALESCE(time_updated, time_created, 0) AS updated FROM session WHERE id = ?'
      )
      .get(sessionId) as Record<string, unknown> | undefined
    if (!session) throw new Error(`zcode session ${sessionId} not found`)

    const messages = sqlite
      .prepare(
        'SELECT id, data, COALESCE(time_created, 0) AS ts FROM message ' +
          'WHERE session_id = ? ORDER BY sequence, time_created'
      )
      .all(sessionId) as Array<Record<string, unknown>>

    // Single JOIN query to load all parts for this session (eliminates N+1 per message)
    const partRowsAll = sqlite
      .prepare(
        'SELECT p.message_id AS messageId, p.data AS data ' +
          'FROM part p JOIN message m ON m.id = p.message_id ' +
          'WHERE m.session_id = ? ' +
          'ORDER BY m.sequence, m.time_created, p.sequence, p.time_created'
      )
      .all(sessionId) as Array<{ messageId: unknown; data: unknown }>

    const partsByMessage = new Map<string, string[]>()
    for (const p of partRowsAll) {
      const mid = String(p.messageId)
      let bucket = partsByMessage.get(mid)
      if (!bucket) {
        bucket = []
        partsByMessage.set(mid, bucket)
      }
      bucket.push(String(p.data))
    }

    const out: NormalizedMessage[] = []
    for (const row of messages) {
      let data: Record<string, unknown>
      try {
        data = JSON.parse(String(row.data)) as Record<string, unknown>
      } catch {
        continue
      }
      const role = String(data.role ?? '')
      const keep =
        role === 'assistant' ||
        (role === 'user' &&
          // semantics filter: only genuine prompts (FORMAT-zcode.md)
          ((data.semantics as Record<string, unknown> | undefined)?.origin ?? 'real_user') ===
            'real_user' &&
          data.synthetic !== true)
      if (!keep) continue

      const parts: NormalizedPart[] = []
      const partDataList = partsByMessage.get(String(row.id)) ?? []
      for (const rawPart of partDataList) {
        let pd: Record<string, unknown>
        try {
          pd = JSON.parse(rawPart) as Record<string, unknown>
        } catch {
          continue
        }
        const type = String(pd.type ?? '')
        if (type === 'text' && typeof pd.text === 'string' && pd.synthetic !== true) {
          parts.push({ type: 'text', text: pd.text })
        } else if (type === 'tool') {
          const state = pd.state as Record<string, unknown> | undefined
          const input = state?.input as Record<string, unknown> | undefined
          const output = typeof state?.output === 'string' ? state.output : undefined
          parts.push({
            type: 'tool-call',
            toolName: String(pd.tool ?? 'tool'),
            text: [
              `[tool ${String(pd.tool ?? '')}]`,
              input ? summarizeInput(input) : '',
              output ? `→ ${output.slice(0, 500)}` : ''
            ]
              .filter(Boolean)
              .join(' ')
          })
        }
      }
      if (parts.length === 0) continue
      out.push({
        externalId: String(row.id),
        role: role === 'assistant' ? 'assistant' : 'user',
        parts,
        timestamp: Number(row.ts ?? 0),
        sequence: out.length
      })
    }

    return {
      externalId: sessionId,
      title: makeTitle(String(session.title ?? '') || firstUserText(out)),
      sourcePath: dbPath,
      cwd: String(session.cwd ?? '') || undefined,
      startedAt: Number(session.started ?? 0),
      updatedAt: Number(session.updated ?? 0) || undefined,
      messages: out
    }
  } finally {
    sqlite.close()
  }
}

function firstUserText(msgs: NormalizedMessage[]): string {
  for (const m of msgs) {
    if (m.role === 'user') {
      const t = (m.parts ?? []).find((p) => p.type === 'text' && p.text)?.text
      if (t) return t.slice(0, 80)
    }
  }
  return ''
}

function summarizeInput(input: Record<string, unknown>): string {
  const cmd = input.command ?? input.path ?? input.pattern ?? input.query
  if (typeof cmd === 'string') return cmd.slice(0, 200)
  return JSON.stringify(input).slice(0, 200)
}

/**
 * Read friendly project names mapped by normalized root path from ZCode's v2
 * index (`~/.zcode/v2/tasks-index.sqlite`), strictly read-only. Active
 * projects take precedence over deleted ones sharing the same root path.
 */
export function readZcodeProjectNames(zcodeHome: string): Record<string, string> {
  const dbPath = join(zcodeHome, 'v2', 'tasks-index.sqlite')
  if (!existsSync(dbPath)) return {}
  let sqlite: DatabaseSync | null = null
  try {
    sqlite = new DatabaseSync(dbPath, { readOnly: true })
    const rows = sqlite
      .prepare(
        "SELECT p.name AS name, pr.root_path AS rootPath FROM projects p " +
          "JOIN project_roots pr ON pr.project_id = p.project_id " +
          "WHERE p.name IS NOT NULL AND TRIM(p.name) != '' AND pr.root_path IS NOT NULL " +
          'ORDER BY p.deleted ASC, p.updated_at DESC'
      )
      .all() as Array<{ name: unknown; rootPath: unknown }>
    const map: Record<string, string> = {}
    for (const r of rows) {
      const norm = normalizePath(String(r.rootPath ?? ''))
      const name = String(r.name ?? '').trim()
      if (norm && name && !(norm in map)) {
        map[norm] = name
      }
    }
    return map
  } catch {
    return {}
  } finally {
    try {
      sqlite?.close()
    } catch {
      /* ignore */
    }
  }
}
