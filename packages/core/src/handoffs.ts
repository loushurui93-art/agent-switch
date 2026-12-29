/**
 * Handoff records (guide §7.2, §24.4): SQLite row for queries + a Markdown
 * file under `.agent-switch/handoffs/` (or legacy `.agent-sync/`) for humans and Git.
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Db } from '@agent-switch/database'
import { repoStatus } from '@agent-switch/git-service'
import { nowIso } from '@agent-switch/shared'
import { logAudit, type ActorType } from './audit'
import { projectRoot, resolveProjectAppDirName } from './projects'

export interface HandoffRow {
  id: string
  projectId: string
  fromAgentId: string | null
  toAgentId: string | null
  summary: string
  completedTasksJson: string | null
  nextStepsJson: string | null
  gitBranch: string | null
  gitHeadSha: string | null
  dirtyFilesJson: string | null
  openQuestionsJson: string | null
  verificationStatus: string | null
  sourceConversationId: string | null
  createdAt: string
}

export interface CreateHandoffInput {
  projectId: string
  summary: string
  fromAgent?: string
  toAgent?: string
  completedTasks?: string[]
  nextSteps?: string[]
  gitBranch?: string | null
  gitHeadSha?: string | null
  dirtyFiles?: string[]
  openQuestions?: string[]
  verificationStatus?: string
  focusFiles?: string[]
  sourceConversationId?: string | null
  actor?: { type: ActorType; id?: string }
}

const HANDOFF_SELECT =
  'SELECT id, project_id AS "projectId", from_agent_id AS "fromAgentId", ' +
  'to_agent_id AS "toAgentId", summary, completed_tasks_json AS "completedTasksJson", ' +
  'next_steps_json AS "nextStepsJson", git_branch AS "gitBranch", git_head_sha AS "gitHeadSha", ' +
  'dirty_files_json AS "dirtyFilesJson", open_questions_json AS "openQuestionsJson", ' +
  'verification_status AS "verificationStatus", source_conversation_id AS "sourceConversationId", ' +
  'created_at AS "createdAt" FROM handoffs'

export function createHandoff(db: Db, input: CreateHandoffInput): HandoffRow {
  const root = projectRoot(db, input.projectId)
  const summary = input.summary.trim()
  if (!summary) throw new Error('handoff summary is required')
  const id = randomUUID()
  const now = nowIso()
  const completed = input.completedTasks ?? []
  const next = input.nextSteps ?? []
  const dirtyFiles = input.dirtyFiles ?? []
  const openQuestions = input.openQuestions ?? []
  const focusFiles = input.focusFiles ?? []

  // Human-readable Markdown copy (guide §24.4 template)
  const rel = join(resolveProjectAppDirName(root), 'handoffs', `${now.slice(0, 10)}-${id.slice(0, 8)}.md`)
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  const mdLines: string[] = [
    '# Agent Handoff',
    '',
    '## Metadata',
    '',
    `- Project: ${db.get<{ name: string }>('SELECT name FROM projects WHERE id = ?', [input.projectId])?.name ?? input.projectId}`,
    `- From Agent: ${input.fromAgent ?? 'unknown'}`,
    `- To Agent: ${input.toAgent ?? 'unknown'}`,
    `- Created At: ${now}`
  ]
  if (input.gitBranch || input.gitHeadSha) {
    mdLines.push(
      `- Git: ${input.gitBranch ?? 'HEAD'}${input.gitHeadSha ? ` (${input.gitHeadSha})` : ''}`
    )
  }
  if (input.verificationStatus) {
    mdLines.push(`- Verification: ${input.verificationStatus}`)
  }
  if (input.sourceConversationId) {
    mdLines.push(`- Source Conversation: ${input.sourceConversationId}`)
  }
  mdLines.push('', '## Summary', '', summary)
  if (completed.length > 0) {
    mdLines.push('', '## Completed Work', '', ...completed.map((t) => `- ${t}`))
  }
  if (next.length > 0) {
    mdLines.push('', '## Next Steps', '', ...next.map((t) => `- ${t}`))
  }
  if (dirtyFiles.length > 0) {
    mdLines.push('', '## Uncommitted Files', '', ...dirtyFiles.slice(0, 50).map((f) => `- ${f}`))
  }
  if (focusFiles.length > 0) {
    mdLines.push('', '## Focus Files', '', ...focusFiles.slice(0, 30).map((f) => `- ${f}`))
  }
  if (openQuestions.length > 0) {
    mdLines.push('', '## Open Questions', '', ...openQuestions.map((q) => `- ${q}`))
  }
  mdLines.push('')
  writeFileSync(abs, mdLines.join('\n'), 'utf8')

  db.run(
    'INSERT INTO handoffs (id, project_id, from_agent_id, to_agent_id, summary, completed_tasks_json, next_steps_json, ' +
      'git_branch, git_head_sha, dirty_files_json, open_questions_json, verification_status, source_conversation_id, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      input.projectId,
      input.fromAgent ?? null,
      input.toAgent ?? null,
      summary,
      JSON.stringify(completed),
      JSON.stringify(next),
      input.gitBranch ?? null,
      input.gitHeadSha ?? null,
      dirtyFiles.length > 0 ? JSON.stringify(dirtyFiles) : null,
      openQuestions.length > 0 ? JSON.stringify(openQuestions) : null,
      input.verificationStatus ?? null,
      input.sourceConversationId ?? null,
      now
    ]
  )
  logAudit(db, {
    projectId: input.projectId,
    actorType: input.actor?.type ?? 'agent',
    actorId: input.actor?.id ?? input.fromAgent,
    action: 'handoff.created',
    targetType: 'handoff',
    targetId: id
  })
  return getHandoff(db, id) as HandoffRow
}

/**
 * Create a handoff enriched with live objective context: Git branch/HEAD/dirty
 * files and the most recent matching conversation in this project.
 */
export async function createRichHandoff(db: Db, input: CreateHandoffInput): Promise<HandoffRow> {
  const root = projectRoot(db, input.projectId)
  let gitBranch = input.gitBranch ?? null
  let gitHeadSha = input.gitHeadSha ?? null
  let dirtyFiles = input.dirtyFiles

  if (gitBranch === null && gitHeadSha === null && dirtyFiles === undefined) {
    try {
      const st = await repoStatus(root)
      if (st.isRepo) {
        gitBranch = st.branch
        gitHeadSha = st.headSha
        dirtyFiles = st.changedFiles
      }
    } catch {
      /* git unavailable or not a repo — continue without snapshot */
    }
  }

  let sourceConversationId = input.sourceConversationId ?? null
  if (!sourceConversationId) {
    try {
      if (input.fromAgent) {
        const sameAgent = db.get<{ id: string }>(
          'SELECT id FROM conversations WHERE project_id = ? AND agent_id = ? ' +
            'ORDER BY COALESCE(updated_at, started_at, imported_at) DESC LIMIT 1',
          [input.projectId, input.fromAgent]
        )
        sourceConversationId = sameAgent?.id ?? null
      }
      if (!sourceConversationId) {
        const latest = db.get<{ id: string }>(
          'SELECT id FROM conversations WHERE project_id = ? ' +
            'ORDER BY COALESCE(updated_at, started_at, imported_at) DESC LIMIT 1',
          [input.projectId]
        )
        sourceConversationId = latest?.id ?? null
      }
    } catch {
      /* conversations table optional in minimal setups */
    }
  }

  return createHandoff(db, {
    ...input,
    gitBranch,
    gitHeadSha,
    dirtyFiles,
    sourceConversationId
  })
}

export function getHandoff(db: Db, id: string): HandoffRow {
  const row = db.get<HandoffRow>(`${HANDOFF_SELECT} WHERE id = ?`, [id])
  if (!row) throw new Error(`no handoff ${id}`)
  return row
}

export function getLatestHandoff(db: Db, projectId: string): HandoffRow | null {
  projectRoot(db, projectId)
  return (
    db.get<HandoffRow>(`${HANDOFF_SELECT} WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`, [
      projectId
    ]) ?? null
  )
}
