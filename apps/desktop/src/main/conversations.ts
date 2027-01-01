/**
 * Conversation IPC: import from all agents' local stores (read-only sources),
 * global feed sync, workspace discovery, project assignment, FTS search, and
 * Resume Context Packs.
 *
 * - Startup auto-import runs global incremental sync across all agents.
 * - A process-wide mutex keeps manual and automatic imports from racing.
 * - Progress is broadcast to all windows and always ends with `phase: 'done'`
 *   so the UI can never get stuck on a spinner.
 */

import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { app, clipboard, webContents } from 'electron'
import type { Db } from '@agent-switch/database'
import {
  assignConversationProject,
  buildResumeContextPack,
  createHandoffFromConversation,
  getConversation,
  importProjectConversations,
  listMessages,
  listRecentConversations,
  readKimiCodeProjectNames,
  readZcodeProjectNames,
  rebindGlobalConversations as rebindGlobalConversationsCore,
  refreshSingleConversation,
  searchMessages,
  syncAllConversationsAsync,
  syncRecentFromSources,
  type GitSummaryInput
} from '@agent-switch/conversation'
import * as core from '@agent-switch/core'
import { GLOBAL_PROJECT_ID, appError } from '@agent-switch/shared'
import * as filesMod from './files'

function scanCachePath(): string {
  return join(app.getPath('userData'), 'codex-scan-cache.json')
}

function sourceEnvOverrides(): {
  codexHome?: string
  claudeHome?: string
  zcodeHome?: string
  kimiCodeHome?: string
} {
  return {
    codexHome: process.env.CODEX_HOME?.trim() || undefined,
    claudeHome: process.env.CLAUDE_CONFIG_DIR?.trim() || undefined,
    zcodeHome: process.env.AGENT_SWITCH_ZCODE_HOME?.trim() || undefined,
    kimiCodeHome: process.env.KIMI_CODE_HOME?.trim() || undefined
  }
}

let importRunning = false

export function isImportRunning(): boolean {
  return importRunning
}

const WORKSPACE_NAMES_TTL_MS = 30_000
let cachedWorkspaceNames: { value: Record<string, string>; expiresAt: number } | null = null

export function invalidateWorkspaceNamesCache(): void {
  cachedWorkspaceNames = null
}

function broadcastProgress(p: unknown): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed()) wc.send('conv:progress', p)
  }
}

export function rebindGlobalConversations(db: Db): number {
  return rebindGlobalConversationsCore(db)
}

export async function importForProject(
  db: Db,
  projectId: string,
  opts: {
    force?: boolean
    matchDirs?: string[]
    titleKeywords?: string[]
    allHistory?: boolean
  } = {}
): Promise<unknown> {
  if (importRunning) return { busy: true }
  const p = core.getProject(db, projectId)
  importRunning = true
  try {
    const summary = await importProjectConversations(
      db,
      { id: p.id, rootPath: p.rootPath },
      {
        ...sourceEnvOverrides(),
        force: opts.force,
        matchDirs: opts.matchDirs,
        titleKeywords: opts.titleKeywords,
        allHistory: opts.allHistory,
        scanCachePath: scanCachePath(),
        onProgress: (prog) => broadcastProgress({ ...prog, projectName: p.name })
      }
    )
    core.logAudit(db, {
      projectId,
      actorType: 'user',
      action: opts.force ? 'conversations.imported' : 'conversations.autoImported',
      targetType: 'project',
      targetId: projectId,
      details: summary as unknown as Record<string, unknown>
    })
    invalidateWorkspaceNamesCache()
    return summary
  } finally {
    importRunning = false
    broadcastProgress({ phase: 'done', projectName: p.name })
  }
}

export async function syncAllGlobal(
  db: Db,
  opts: { force?: boolean; limit?: number } = {}
): Promise<unknown> {
  if (importRunning) return { busy: true }
  importRunning = true
  try {
    const summary = await syncAllConversationsAsync(db, {
      ...sourceEnvOverrides(),
      force: opts.force,
      maxParsePerSync: opts.limit ?? 200,
      scanCachePath: scanCachePath(),
      onProgress: (prog) => broadcastProgress({ ...prog, projectName: '全部本地会话' })
    })
    core.logAudit(db, {
      actorType: 'user',
      action: 'conversations.globalSynced',
      targetType: 'conversations',
      details: summary as unknown as Record<string, unknown>
    })
    invalidateWorkspaceNamesCache()
    return summary
  } finally {
    importRunning = false
    broadcastProgress({ phase: 'done', projectName: '全部本地会话' })
  }
}

/** Background hook: global incremental sync across all agents (cheap scan-cache mode). */
export async function autoImportAll(getDb: () => Db): Promise<void> {
  if (importRunning) return
  importRunning = true
  try {
    const s = await syncAllConversationsAsync(getDb(), {
      ...sourceEnvOverrides(),
      force: false,
      maxParsePerSync: 100,
      scanCachePath: scanCachePath(),
      onProgress: (prog) => broadcastProgress({ ...prog, projectName: '全部本地会话' })
    })
    const n = s.imported + s.updated
    if (n > 0) {
      console.log(`[main] auto-import global: +${s.imported} new, ${s.updated} updated`)
      invalidateWorkspaceNamesCache()
    }
  } catch (e) {
    console.warn('[main] global auto-import failed:', e)
  } finally {
    importRunning = false
    broadcastProgress({ phase: 'done', projectName: '全部本地会话' })
  }
}

export function listRecent(
  db: Db,
  opts: {
    projectId?: string
    agentId?: string
    sinceDays?: number
    query?: string
    limit?: number
  } = {}
): unknown {
  return listRecentConversations(db, { ...opts, limit: opts.limit ?? 300 })
}

export function messagesOf(db: Db, conversationId: string): unknown {
  return listMessages(db, conversationId)
}

export function workspaceNames(): Record<string, string> {
  if (process.env.AGENT_SWITCH_E2E_DIR) return {}
  const now = Date.now()
  if (cachedWorkspaceNames && now < cachedWorkspaceNames.expiresAt) {
    return cachedWorkspaceNames.value
  }
  const zcodeHome = process.env.AGENT_SWITCH_ZCODE_HOME || join(homedir(), '.zcode')
  const kimiCodeHome = process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
  const value: Record<string, string> = {
    ...readKimiCodeProjectNames(kimiCodeHome),
    ...readZcodeProjectNames(zcodeHome)
  }
  cachedWorkspaceNames = { value, expiresAt: now + WORKSPACE_NAMES_TTL_MS }
  return value
}

export interface DiscoveredWorkspace {
  path: string
  name: string
  count: number
  lastUpdatedAt: string | null
}

/**
 * Return recent distinct conversation `cwd` folders that exist on disk and are
 * not yet registered as managed projects, sorted by recency then session count.
 */
export function discoverRecentWorkspaces(db: Db, limit = 12): DiscoveredWorkspace[] {
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 12, 1), 50)
  const projects = core.listProjects(db)
  const registeredRoots = projects
    .map((p) => core.normalizePathForMatch(p.rootPath))
    .filter((p) => p.length > 0)

  const rows = db.all<{ cwd: string; count: number; lastUpdatedAt: string | null }>(
    `SELECT cwd, COUNT(*) AS count, MAX(COALESCE(updated_at, imported_at)) AS "lastUpdatedAt"
     FROM conversations
     WHERE cwd IS NOT NULL AND TRIM(cwd) != ''
     GROUP BY cwd`
  )

  const merged = new Map<string, DiscoveredWorkspace>()
  for (const r of rows) {
    const cleanPath = r.cwd.replace(/^\\\\\?\\/i, '').trim()
    if (!cleanPath) continue
    const norm = core.normalizePathForMatch(cleanPath)
    if (!norm) continue

    const isRegistered = registeredRoots.some(
      (root) => norm === root || norm.startsWith(`${root}/`)
    )
    if (isRegistered) continue

    let isDir: boolean
    try {
      isDir = existsSync(cleanPath) && statSync(cleanPath).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue

    const prev = merged.get(norm)
    if (!prev) {
      merged.set(norm, {
        path: cleanPath,
        name: basename(cleanPath) || cleanPath,
        count: Number(r.count) || 0,
        lastUpdatedAt: r.lastUpdatedAt ?? null
      })
    } else {
      const nextCount = prev.count + (Number(r.count) || 0)
      const prevTs = prev.lastUpdatedAt ? Date.parse(prev.lastUpdatedAt) || 0 : 0
      const curTs = r.lastUpdatedAt ? Date.parse(r.lastUpdatedAt) || 0 : 0
      merged.set(norm, {
        path: curTs > prevTs ? cleanPath : prev.path,
        name: basename(curTs > prevTs ? cleanPath : prev.path) || prev.name,
        count: nextCount,
        lastUpdatedAt: curTs > prevTs ? r.lastUpdatedAt : prev.lastUpdatedAt
      })
    }
  }

  return [...merged.values()]
    .sort((a, b) => {
      const ta = a.lastUpdatedAt ? Date.parse(a.lastUpdatedAt) || 0 : 0
      const tb = b.lastUpdatedAt ? Date.parse(b.lastUpdatedAt) || 0 : 0
      if (tb !== ta) return tb - ta
      return b.count - a.count
    })
    .slice(0, safeLimit)
}

export function search(
  db: Db,
  q: {
    query: string
    projectId?: string
    agentId?: string
    sinceDays?: number
    limit?: number
    dedupeByConversation?: boolean
  }
): unknown {
  return searchMessages(db, q)
}

export function assignProject(db: Db, conversationId: string, projectId: string): unknown {
  const row = assignConversationProject(db, conversationId, projectId)
  core.logAudit(db, {
    projectId: projectId === GLOBAL_PROJECT_ID ? undefined : projectId,
    actorType: 'user',
    action: 'conversations.assigned',
    targetType: 'conversation',
    targetId: row.id,
    details: { projectId }
  })
  return row
}

export async function buildResumePack(
  db: Db,
  opts: {
    conversationId: string
    projectId?: string
    targetAgent?: string
    maxMessages?: number
    includeTools?: boolean
    includeProjectContext?: boolean
  }
): Promise<unknown> {
  if (!importRunning && !process.env.AGENT_SWITCH_E2E_DIR) {
    try {
      refreshSingleConversation(db, opts.conversationId, {
        codexHome: process.env.CODEX_HOME?.trim() || undefined
      })
    } catch {
      /* continue with cached DB content if refresh fails */
    }
  }

  const conv = getConversation(db, opts.conversationId)
  const targetPid =
    opts.projectId && opts.projectId !== GLOBAL_PROJECT_ID
      ? opts.projectId
      : conv && conv.projectId !== GLOBAL_PROJECT_ID
        ? conv.projectId
        : undefined

  let gitSummary: GitSummaryInput | undefined
  if (targetPid) {
    try {
      const p = core.getProject(db, targetPid)
      gitSummary = (await filesMod.gitStatus(p.rootPath)) as GitSummaryInput
    } catch {
      /* optional git status */
    }
  }
  return buildResumeContextPack(db, { ...opts, gitSummary })
}

export function createHandoffFromConv(
  db: Db,
  opts: { conversationId: string; projectId: string; toAgent?: string }
): unknown {
  return createHandoffFromConversation(db, opts)
}

export async function getProjectBriefing(db: Db, projectId: string): Promise<unknown> {
  return core.buildWorkBriefing(db, { projectId, budget: 'compact' })
}

export interface QuickRelayResult {
  markdown: string
  title: string
  sourceLabel: string
  charCount: number
  targetAgent: string | null
  conversationId: string | null
  copied: boolean
}

export async function buildQuickRelay(
  db: Db,
  opts: {
    projectId?: string
    conversationId?: string
    targetAgent?: string
    copyToClipboard?: boolean
  }
): Promise<QuickRelayResult> {
  if (!importRunning && !process.env.AGENT_SWITCH_E2E_DIR) {
    try {
      syncRecentFromSources(db, {
        ...sourceEnvOverrides(),
        minIntervalMs: 3000,
        maxParsePerSync: 10,
        scanCachePath: scanCachePath()
      })
    } catch {
      /* non-fatal pre-relay sync */
    }
  }

  const targetAgent = opts.targetAgent?.trim() || null
  let result: Omit<QuickRelayResult, 'copied'>

  if (opts.conversationId) {
    const pack = (await buildResumePack(db, {
      conversationId: opts.conversationId,
      projectId: opts.projectId,
      targetAgent: targetAgent ?? undefined
    })) as {
      markdown: string
      conversationTitle: string
      agentId: string
      charCount: number
      targetAgent?: string | null
    }
    result = {
      markdown: pack.markdown,
      title: pack.conversationTitle,
      sourceLabel: pack.agentId,
      charCount: pack.charCount,
      targetAgent: pack.targetAgent ?? targetAgent,
      conversationId: opts.conversationId
    }
  } else if (opts.projectId && opts.projectId !== GLOBAL_PROJECT_ID) {
    const b = await core.buildWorkBriefing(db, { projectId: opts.projectId, budget: 'compact' })
    const sourceLabel = b.fallbackHandoff?.sourceAgentId ?? b.handoff?.fromAgentId ?? '项目进展'
    result = {
      markdown: b.briefingMarkdown,
      title: b.project.name,
      sourceLabel,
      charCount: b.briefingMarkdown.length,
      targetAgent,
      conversationId: null
    }
  } else {
    const latest = listRecentConversations(db, { limit: 1 })[0]
    if (!latest) {
      throw appError('INVALID_INPUT', '还没有可交接的聊天或项目记录，先点一下「刷新记录」吧。')
    }
    const pack = (await buildResumePack(db, {
      conversationId: latest.id,
      targetAgent: targetAgent ?? undefined
    })) as {
      markdown: string
      conversationTitle: string
      agentId: string
      charCount: number
      targetAgent?: string | null
    }
    result = {
      markdown: pack.markdown,
      title: pack.conversationTitle,
      sourceLabel: pack.agentId,
      charCount: pack.charCount,
      targetAgent: pack.targetAgent ?? targetAgent,
      conversationId: latest.id
    }
  }

  let copied = false
  if (opts.copyToClipboard) {
    clipboard.writeText(result.markdown)
    copied = true
  }

  return { ...result, copied }
}
