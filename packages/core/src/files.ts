/**
 * File change reporting (guide §7.2, §12.2). Watcher events carry no agent
 * attribution (agent_id NULL); agents may claim changes via MCP, but a
 * claim is recorded as a claim, not proof. All paths are confined to the
 * project root.
 */

import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import type { Db } from '@agent-switch/database'
import { nowIso } from '@agent-switch/shared'
import { logAudit, type ActorType } from './audit'
import { projectRoot } from './projects'
import { resolveWithin } from './paths'

export interface FileEventRow {
  id: string
  projectId: string
  relativePath: string
  eventType: string
  agentId: string | null
  contentHash: string | null
  note: string | null
  timestamp: string
}

const EVENT_TYPES = ['add', 'change', 'unlink', 'rename'] as const
export type FileEventType = (typeof EVENT_TYPES)[number]

export interface ReportFileChangeInput {
  projectId: string
  relativePath: string
  eventType: FileEventType
  agentId?: string
  note?: string
  actor?: { type: ActorType; id?: string }
}

const FILE_EVENT_SELECT =
  'SELECT id, project_id AS "projectId", relative_path AS "relativePath", event_type AS "eventType", ' +
  'agent_id AS "agentId", content_hash AS "contentHash", note, timestamp FROM file_events'

/** Maximum file size (10 MiB) read into memory for SHA-256 hashing. */
export const MAX_HASH_BYTES = 10 * 1024 * 1024

export function reportFileChange(db: Db, input: ReportFileChangeInput): FileEventRow {
  const root = projectRoot(db, input.projectId)
  const rel = input.relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
  // Reject traversal before touching the filesystem (guide §15.2)
  const abs = resolveWithin(root, rel)

  const id = randomUUID()
  const now = nowIso()
  let hash: string | null = null
  if (input.eventType !== 'unlink') {
    try {
      const st = statSync(abs)
      if (st.isFile() && st.size <= MAX_HASH_BYTES) {
        hash = createHash('sha256').update(readFileSync(abs)).digest('hex')
      }
    } catch {
      /* file vanished, unreadable, or locked — record event without hash */
      hash = null
    }
  }

  db.run(
    'INSERT INTO file_events (id, project_id, relative_path, event_type, agent_id, content_hash, note, timestamp) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, input.projectId, rel, input.eventType, input.agentId ?? null, hash, input.note ?? null, now]
  )
  logAudit(db, {
    projectId: input.projectId,
    actorType: input.actor?.type ?? 'agent',
    actorId: input.actor?.id ?? input.agentId,
    action: 'file.reported',
    targetType: 'file',
    targetId: rel,
    details: { eventType: input.eventType, claimed: Boolean(input.agentId) }
  })
  return db.get<FileEventRow>(`${FILE_EVENT_SELECT} WHERE id = ?`, [id]) as FileEventRow
}

export function listFileEvents(db: Db, projectId: string, limit = 100): FileEventRow[] {
  projectRoot(db, projectId)
  return db.all<FileEventRow>(
    `${FILE_EVENT_SELECT} WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?`,
    [projectId, limit]
  )
}

export { EVENT_TYPES }
