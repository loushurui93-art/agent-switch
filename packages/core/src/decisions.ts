/**
 * Technical decisions (guide §7.2, §8): SQLite row + Markdown file under
 * `.agent-switch/context/decisions/` (or legacy `.agent-sync/`).
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Db } from '@agent-switch/database'
import {
  appError,
  DECISION_STATUSES,
  nowIso,
  type DecisionStatus
} from '@agent-switch/shared'
import { logAudit, type ActorType } from './audit'
import { projectRoot, resolveProjectAppDirName } from './projects'

export interface DecisionRow {
  id: string
  projectId: string
  title: string
  summary: string | null
  relativePath: string | null
  agentId: string | null
  status: DecisionStatus
  decidedAt: string
  createdAt: string
}

export interface RecordDecisionInput {
  projectId: string
  title: string
  summary?: string
  agentId?: string
  actor?: { type: ActorType; id?: string }
}

export interface ListDecisionsOptions {
  includeSuperseded?: boolean
}

const DECISION_SELECT =
  'SELECT id, project_id AS "projectId", title, summary, relative_path AS "relativePath", ' +
  'agent_id AS "agentId", status, decided_at AS "decidedAt", created_at AS "createdAt" FROM decisions'

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'decision'
  )
}

export function recordDecision(db: Db, input: RecordDecisionInput): DecisionRow {
  const root = projectRoot(db, input.projectId)
  const title = input.title.trim()
  if (!title) throw new Error('decision title is required')
  const id = randomUUID()
  const now = nowIso()
  const rel = join(
    resolveProjectAppDirName(root),
    'context',
    'decisions',
    `${now.slice(0, 10)}-${slugify(title)}-${id.slice(0, 8)}.md`
  )
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, `# ADR: ${title}\n\n- Date: ${now}\n- Agent: ${input.agentId ?? 'unknown'}\n- Status: active\n\n## Context\n\n## Decision\n\n${input.summary?.trim() ?? ''}\n\n## Consequences\n`, 'utf8')

  db.run(
    'INSERT INTO decisions (id, project_id, title, summary, relative_path, agent_id, status, decided_at, created_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)",
    [id, input.projectId, title, input.summary?.trim() ?? null, rel, input.agentId ?? null, now, now]
  )
  logAudit(db, {
    projectId: input.projectId,
    actorType: input.actor?.type ?? 'agent',
    actorId: input.actor?.id ?? input.agentId,
    action: 'decision.recorded',
    targetType: 'decision',
    targetId: id
  })
  return db.get<DecisionRow>(`${DECISION_SELECT} WHERE id = ?`, [id]) as DecisionRow
}

export function listDecisions(
  db: Db,
  projectId: string,
  opts: ListDecisionsOptions = {}
): DecisionRow[] {
  projectRoot(db, projectId)
  if (opts.includeSuperseded) {
    return db.all<DecisionRow>(
      `${DECISION_SELECT} WHERE project_id = ? ORDER BY decided_at DESC`,
      [projectId]
    )
  }
  return db.all<DecisionRow>(
    `${DECISION_SELECT} WHERE project_id = ? AND status != 'superseded' ORDER BY decided_at DESC`,
    [projectId]
  )
}

export function updateDecisionStatus(
  db: Db,
  projectId: string,
  id: string,
  status: DecisionStatus
): DecisionRow {
  projectRoot(db, projectId)
  if (!(DECISION_STATUSES as readonly string[]).includes(status)) {
    throw appError('INVALID_INPUT', `invalid decision status: ${status}`)
  }
  const existing = db.get<DecisionRow>(
    `${DECISION_SELECT} WHERE project_id = ? AND id = ?`,
    [projectId, id]
  )
  if (!existing) {
    throw appError('CONTEXT_NOT_FOUND', `no decision ${id} in project ${projectId}`)
  }
  db.run('UPDATE decisions SET status = ? WHERE project_id = ? AND id = ?', [
    status,
    projectId,
    id
  ])
  logAudit(db, {
    projectId,
    actorType: 'user',
    action: 'decision.status_updated',
    targetType: 'decision',
    targetId: id,
    details: { fromStatus: existing.status, status }
  })
  return db.get<DecisionRow>(`${DECISION_SELECT} WHERE project_id = ? AND id = ?`, [
    projectId,
    id
  ]) as DecisionRow
}
