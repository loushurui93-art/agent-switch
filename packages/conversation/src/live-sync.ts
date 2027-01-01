/**
 * Fast on-demand incremental sync from all local agent stores (ZCode, Codex,
 * Claude Code, Antigravity, DeepSeek Harness, Kimi Code) for MCP tool calls. Only parses
 * sessions that are missing from the database or whose source timestamp is
 * newer than the indexed `updated_at`.
 *
 * IMPORTANT: Never write to stdout (`console.log`) here — STDIO MCP transport
 * owns stdout for JSON-RPC framing. Log warnings via `console.error` only.
 */

import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Db } from '@agent-switch/database'
import { listProjects, normalizePathForMatch, resolveProjectByPath } from '@agent-switch/core'
import { GLOBAL_PROJECT_ID } from '@agent-switch/shared'
import { importConversation, type AgentId } from './import'
import { PARSER_VERSION, type NormalizedConversation, type SourceSummary } from './model'
import type { ImportProgress } from './project-import'
import { listZcodeSessions, loadZcodeSession } from './sources/zcode'
import {
  codexRegistryTitles,
  listCodexThreads,
  loadCodexThread,
  loadScanCacheFile,
  sanitizeStoredCodexConversations,
  saveScanCacheFile,
  type ScanCache
} from './sources/codex'
import { listClaudeSessions, loadClaudeSession } from './sources/claude'
import { listAntigravitySessions, loadAntigravitySession } from './sources/antigravity'
import {
  listDeepSeekHarnessSessions,
  loadDeepSeekHarnessSession
} from './sources/deepseek-harness'
import { listKimiCodeSessions, loadKimiCodeSession } from './sources/kimi-code'

export interface LiveSyncOptions {
  zcodeHome?: string
  codexHome?: string
  claudeHome?: string
  antigravityHome?: string
  deepseekHarnessHome?: string
  kimiCodeHome?: string
  scanCachePath?: string
  maxParsePerSync?: number
  minIntervalMs?: number
  force?: boolean
}

export interface LiveSyncResult {
  imported: number
  updated: number
  skipped: number
  throttled: boolean
  errors: number
}

export interface AsyncGlobalSyncOptions extends LiveSyncOptions {
  onProgress?: (p: ImportProgress) => void
}

export interface RefreshSingleConversationOptions {
  force?: boolean
  codexHome?: string
}

export interface RefreshSingleConversationResult {
  refreshed: boolean
  updated: boolean
  reason?: 'not-found' | 'missing-source' | 'unsupported-agent' | 'unchanged' | 'updated' | 'error'
}

interface ParsedSourceStamp {
  mtimeMs: number
  size: number
  empty: boolean
  parser: string
}

const lastSyncByDb = new WeakMap<Db, number>()
const parsedStampsByDb = new WeakMap<Db, Map<string, ParsedSourceStamp>>()

function getParsedStamps(db: Db): Map<string, ParsedSourceStamp> {
  let map = parsedStampsByDb.get(db)
  if (!map) {
    map = new Map()
    parsedStampsByDb.set(db, map)
  }
  return map
}

function statSafe(abs: string): { mtimeMs: number; size: number } | null {
  try {
    const st = statSync(abs)
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return null
  }
}

function stampKey(agentId: AgentId, summary: SourceSummary): string {
  return agentId === 'zcode' ? `zcode:${summary.externalId}` : summary.sourcePath
}

function shouldSkipUnchanged(
  key: string,
  agentId: AgentId,
  summary: SourceSummary,
  existingMs: number | undefined,
  force: boolean,
  needsReparse: Set<string>,
  cache: ScanCache | undefined,
  stamps: Map<string, ParsedSourceStamp>
): boolean {
  if (force) return false
  const convKey = `${agentId}:${summary.externalId}`
  if (needsReparse.has(convKey)) return false

  if (existingMs !== undefined && summary.updatedAt <= existingMs + 1000) {
    return true
  }

  // For file-backed sessions, check exact (mtimeMs, size, parser) stamp so
  // files with trailing non-message writes (mtimeMs > lastMessageTs) or
  // 0-message empty files are NOT re-parsed on every sync tick.
  if (agentId !== 'zcode') {
    const st = statSafe(summary.sourcePath)
    if (st) {
      const mem = stamps.get(key)
      if (
        mem &&
        mem.mtimeMs === st.mtimeMs &&
        mem.size === st.size &&
        mem.parser === PARSER_VERSION &&
        (mem.empty || existingMs !== undefined)
      ) {
        return true
      }
      const cHit = cache?.[summary.sourcePath]
      if (
        cHit &&
        cHit.parsedMtimeMs === st.mtimeMs &&
        cHit.parsedSize === st.size &&
        cHit.parsedParser === PARSER_VERSION &&
        (cHit.parsedEmpty || existingMs !== undefined)
      ) {
        return true
      }
    }
  } else {
    // ZCode rows share one db.sqlite: use session updatedAt stamp
    const mem = stamps.get(key)
    if (
      mem &&
      mem.mtimeMs === summary.updatedAt &&
      mem.parser === PARSER_VERSION &&
      (mem.empty || existingMs !== undefined)
    ) {
      return true
    }
  }

  return false
}

function recordParsedStamp(
  key: string,
  agentId: AgentId,
  summary: SourceSummary,
  isEmpty: boolean,
  cache: ScanCache | undefined,
  stamps: Map<string, ParsedSourceStamp>
): void {
  if (agentId === 'zcode') {
    stamps.set(key, {
      mtimeMs: summary.updatedAt,
      size: 0,
      empty: isEmpty,
      parser: PARSER_VERSION
    })
    return
  }
  const st = statSafe(summary.sourcePath)
  if (!st) return
  stamps.set(key, {
    mtimeMs: st.mtimeMs,
    size: st.size,
    empty: isEmpty,
    parser: PARSER_VERSION
  })
  if (cache && cache[summary.sourcePath]) {
    cache[summary.sourcePath] = {
      ...cache[summary.sourcePath],
      parsedMtimeMs: st.mtimeMs,
      parsedSize: st.size,
      parsedEmpty: isEmpty,
      parsedParser: PARSER_VERSION
    }
  }
}

function buildExistingAndReparseMaps(db: Db): {
  existingMap: Map<string, number>
  needsReparse: Set<string>
} {
  const existingRows = db.all<{
    agentId: string
    externalId: string | null
    updatedAt: string | null
    importedAt: string
  }>(
    'SELECT agent_id AS "agentId", external_id AS "externalId", updated_at AS "updatedAt", imported_at AS "importedAt" FROM conversations'
  )
  const existingMap = new Map<string, number>()
  for (const r of existingRows) {
    if (!r.externalId) continue
    const ts = Date.parse(r.updatedAt ?? r.importedAt) || 0
    existingMap.set(`${r.agentId}:${r.externalId}`, ts)
  }

  // Legacy Codex rows (missing cwd/updated_at, boilerplate title, or older parser version)
  // are queued for re-parsing so they backfill clean text, titles, cwd, and timestamps.
  const needsReparse = new Set<string>()
  const parserNeedle = `%"parser":"${PARSER_VERSION}"%`
  for (const r of db.all<{ externalId: string | null }>(
    `SELECT c.external_id AS "externalId" FROM conversations c
     WHERE c.agent_id = 'codex' AND c.external_id IS NOT NULL AND (
       c.updated_at IS NULL OR c.cwd IS NULL OR
       c.title LIKE '<%' OR c.title LIKE '# AGENTS.md%' OR c.title LIKE 'Distinguish instructions%' OR
       EXISTS (
         SELECT 1 FROM messages m
         WHERE m.conversation_id = c.id AND (m.content_json IS NULL OR m.content_json NOT LIKE ?)
       )
     )`,
    [parserNeedle]
  )) {
    if (r.externalId) needsReparse.add(`codex:${r.externalId}`)
  }
  return { existingMap, needsReparse }
}

interface EnumeratedSources {
  zDbPath: string
  chome: string
  byAgent: Record<AgentId, SourceSummary[]>
  errors: number
}

function enumerateAllSources(
  opts: LiveSyncOptions,
  cache: ScanCache | undefined,
  logTag: string
): EnumeratedSources {
  const zhome = opts.zcodeHome ?? join(homedir(), '.zcode')
  const chome = opts.codexHome ?? join(homedir(), '.codex')
  const claudeHome = opts.claudeHome ?? join(homedir(), '.claude')
  const agyHome = opts.antigravityHome ?? join(homedir(), '.gemini', 'antigravity')
  const dshHome = opts.deepseekHarnessHome ?? (process.env.DSH_HOME || join(homedir(), '.dsh'))
  const kimiHome =
    opts.kimiCodeHome ?? (process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code'))
  const legacyKimiHome = opts.kimiCodeHome
    ? ''
    : process.env.KIMI_SHARE_DIR?.trim() || join(homedir(), '.kimi')
  const zDbPath = join(zhome, 'cli', 'db', 'db.sqlite')

  let errors = 0
  const safeList = (agent: AgentId, fn: () => SourceSummary[]): SourceSummary[] => {
    try {
      return fn()
    } catch (e) {
      errors++
      console.error(`${logTag} ${agent} list failed:`, e)
      return []
    }
  }

  const byAgent: Record<AgentId, SourceSummary[]> = {
    zcode: safeList('zcode', () => listZcodeSessions(zDbPath)),
    codex: safeList('codex', () => listCodexThreads(join(chome, 'sessions'), undefined, cache)),
    'claude-code': safeList('claude-code', () => listClaudeSessions(claudeHome, undefined, cache)),
    antigravity: safeList('antigravity', () =>
      listAntigravitySessions(agyHome, undefined, cache)
    ),
    'deepseek-harness': safeList('deepseek-harness', () =>
      listDeepSeekHarnessSessions(dshHome, undefined, cache)
    ),
    'kimi-code': safeList('kimi-code', () => {
      const primary = listKimiCodeSessions(kimiHome, undefined, cache)
      if (!legacyKimiHome || legacyKimiHome === kimiHome || !existsSync(legacyKimiHome)) {
        return primary
      }
      const seen = new Set(primary.map((s) => s.externalId))
      const legacy = listKimiCodeSessions(legacyKimiHome, undefined, cache).filter(
        (s) => !seen.has(s.externalId)
      )
      return [...primary, ...legacy]
    })
  }

  if (opts.scanCachePath && cache) {
    const alive = new Set(
      [
        ...byAgent.codex,
        ...byAgent['claude-code'],
        ...byAgent.antigravity,
        ...byAgent['deepseek-harness'],
        ...byAgent['kimi-code']
      ].map((t) => t.sourcePath)
    )
    for (const p of Object.keys(cache)) {
      if (!alive.has(p)) delete cache[p]
    }
    saveScanCacheFile(opts.scanCachePath, cache)
  }

  return { zDbPath, chome, byAgent, errors }
}

function loadSourceItem(
  agentId: AgentId,
  summary: SourceSummary,
  zDbPath: string,
  cTitles: Map<string, string> | null
): NormalizedConversation {
  switch (agentId) {
    case 'zcode':
      return loadZcodeSession(zDbPath, summary.externalId)
    case 'codex':
      return loadCodexThread(summary.sourcePath, cTitles?.get(summary.externalId))
    case 'claude-code':
      return loadClaudeSession(summary.sourcePath)
    case 'antigravity':
      return loadAntigravitySession(summary.sourcePath, {
        externalId: summary.externalId,
        title: summary.title || undefined,
        cwd: summary.cwd || undefined
      })
    case 'deepseek-harness':
      return loadDeepSeekHarnessSession(summary.sourcePath, {
        title: summary.title || undefined,
        cwd: summary.cwd || undefined
      })
    case 'kimi-code':
      return loadKimiCodeSession(summary.sourcePath, {
        externalId: summary.externalId,
        title: summary.title || undefined,
        cwd: summary.cwd || undefined
      })
  }
}

const yieldToEventLoop = (): Promise<void> => new Promise((r) => setImmediate(r))

/**
 * Chunked async global sync for the desktop UI: scans all supported agents
 * without requiring a project directory, yielding between parses so the
 * Electron main thread and renderer stay responsive.
 */
export async function syncAllConversationsAsync(
  db: Db,
  opts: AsyncGlobalSyncOptions = {}
): Promise<LiveSyncResult> {
  const maxParse = opts.maxParsePerSync ?? 200
  let cache: ScanCache | undefined
  if (opts.scanCachePath) {
    cache = loadScanCacheFile(opts.scanCachePath)
  }

  const enumerated = enumerateAllSources(opts, cache, '[conv] global-sync')
  let errors = enumerated.errors
  const stamps = getParsedStamps(db)
  const { existingMap, needsReparse } = buildExistingAndReparseMaps(db)

  const candidates: Array<{ agentId: AgentId; summary: SourceSummary }> = []
  let skipped = 0
  for (const agentId of Object.keys(enumerated.byAgent) as AgentId[]) {
    for (const s of enumerated.byAgent[agentId]) {
      const convKey = `${agentId}:${s.externalId}`
      const existingMs = existingMap.get(convKey)
      if (
        shouldSkipUnchanged(
          stampKey(agentId, s),
          agentId,
          s,
          existingMs,
          Boolean(opts.force),
          needsReparse,
          cache,
          stamps
        )
      ) {
        skipped++
        continue
      }
      candidates.push({ agentId, summary: s })
    }
  }

  candidates.sort((a, b) => b.summary.updatedAt - a.summary.updatedAt)
  const todo = candidates.slice(0, maxParse)
  skipped += Math.max(0, candidates.length - todo.length)

  opts.onProgress?.({
    agent: 'all',
    done: 0,
    total: todo.length,
    title: '全部本地会话'
  })

  const needsCodexTitles = todo.some((c) => c.agentId === 'codex')
  let cTitles: Map<string, string> | null = null
  if (needsCodexTitles) {
    try {
      cTitles = codexRegistryTitles(join(enumerated.chome, 'state_5.sqlite'))
    } catch (e) {
      console.error('[conv] global-sync codex titles failed:', e)
      cTitles = new Map()
    }
  }

  let imported = 0
  let updated = 0
  let done = 0
  let stampsDirty = false

  for (const item of todo) {
    await yieldToEventLoop()
    try {
      const conv = loadSourceItem(item.agentId, item.summary, enumerated.zDbPath, cTitles)
      const cwd = conv.cwd || item.summary.cwd
      const matched = cwd ? resolveProjectByPath(db, cwd) : null
      const targetProjectId = matched?.id ?? GLOBAL_PROJECT_ID

      const outcome = importConversation(db, targetProjectId, item.agentId, conv)
      if (outcome.updated) updated++
      else if (outcome.imported) imported++
      else skipped++

      recordParsedStamp(
        stampKey(item.agentId, item.summary),
        item.agentId,
        item.summary,
        outcome.reason === 'empty',
        cache,
        stamps
      )
      stampsDirty = true
    } catch (e) {
      errors++
      console.error(`[conv] global-sync ${item.agentId}:${item.summary.externalId} failed:`, e)
    }
    done++
    opts.onProgress?.({
      agent: item.agentId,
      done,
      total: todo.length,
      title: item.summary.title || item.summary.externalId
    })
  }

  if (opts.scanCachePath && cache && stampsDirty) {
    saveScanCacheFile(opts.scanCachePath, cache)
  }

  try {
    sanitizeStoredCodexConversations(db)
  } catch (e) {
    console.error('[conv] global-sync sanitize codex failed:', e)
  }

  lastSyncByDb.set(db, Date.now())
  return { imported, updated, skipped, throttled: false, errors }
}

export function syncRecentFromSources(db: Db, opts: LiveSyncOptions = {}): LiveSyncResult {
  const minIntervalMs = opts.minIntervalMs ?? 5000
  const maxParse = opts.maxParsePerSync ?? 25
  const now = Date.now()
  const prev = lastSyncByDb.get(db) ?? 0
  if (!opts.force && minIntervalMs > 0 && now - prev < minIntervalMs) {
    return { imported: 0, updated: 0, skipped: 0, throttled: true, errors: 0 }
  }

  let cache: ScanCache | undefined
  if (opts.scanCachePath) {
    cache = loadScanCacheFile(opts.scanCachePath)
  }

  const enumerated = enumerateAllSources(opts, cache, '[cas-mcp] live-sync')
  let errors = enumerated.errors
  const stamps = getParsedStamps(db)
  const { existingMap, needsReparse } = buildExistingAndReparseMaps(db)

  const candidates: Array<{ agentId: AgentId; summary: SourceSummary }> = []
  let skipped = 0
  for (const agentId of Object.keys(enumerated.byAgent) as AgentId[]) {
    for (const s of enumerated.byAgent[agentId]) {
      const convKey = `${agentId}:${s.externalId}`
      const existingMs = existingMap.get(convKey)
      if (
        shouldSkipUnchanged(
          stampKey(agentId, s),
          agentId,
          s,
          existingMs,
          Boolean(opts.force),
          needsReparse,
          cache,
          stamps
        )
      ) {
        skipped++
        continue
      }
      candidates.push({ agentId, summary: s })
    }
  }

  candidates.sort((a, b) => b.summary.updatedAt - a.summary.updatedAt)
  const todo = candidates.slice(0, maxParse)
  skipped += Math.max(0, candidates.length - todo.length)

  const needsCodexTitles = todo.some((c) => c.agentId === 'codex')
  let cTitles: Map<string, string> | null = null
  if (needsCodexTitles) {
    try {
      cTitles = codexRegistryTitles(join(enumerated.chome, 'state_5.sqlite'))
    } catch (e) {
      console.error('[cas-mcp] live-sync codex titles failed:', e)
      cTitles = new Map()
    }
  }

  let imported = 0
  let updated = 0
  let stampsDirty = false

  for (const item of todo) {
    try {
      const conv = loadSourceItem(item.agentId, item.summary, enumerated.zDbPath, cTitles)
      const cwd = conv.cwd || item.summary.cwd
      const matched = cwd ? resolveProjectByPath(db, cwd) : null
      const targetProjectId = matched?.id ?? GLOBAL_PROJECT_ID

      const outcome = importConversation(db, targetProjectId, item.agentId, conv)
      if (outcome.updated) updated++
      else if (outcome.imported) imported++
      else skipped++

      recordParsedStamp(
        stampKey(item.agentId, item.summary),
        item.agentId,
        item.summary,
        outcome.reason === 'empty',
        cache,
        stamps
      )
      stampsDirty = true
    } catch (e) {
      errors++
      console.error(`[cas-mcp] live-sync ${item.agentId}:${item.summary.externalId} failed:`, e)
    }
  }

  if (opts.scanCachePath && cache && stampsDirty) {
    saveScanCacheFile(opts.scanCachePath, cache)
  }

  try {
    sanitizeStoredCodexConversations(db)
  } catch (e) {
    console.error('[conv] global-sync sanitize codex failed:', e)
  }

  lastSyncByDb.set(db, Date.now())
  return { imported, updated, skipped, throttled: false, errors }
}

/**
 * Scan global/unassigned conversations (`project_id = '__global__'` or NULL)
 * whose `cwd` matches a registered project root, and rebind them to the
 * longest-prefix matching project. Returns the number of rebound rows.
 */
export function rebindGlobalConversations(db: Db): number {
  const projects = listProjects(db)
  if (projects.length === 0) return 0

  const roots = projects
    .map((p) => ({ id: p.id, norm: normalizePathForMatch(p.rootPath) }))
    .filter((p) => p.norm.length > 0)
    .sort((a, b) => b.norm.length - a.norm.length)

  const rows = db.all<{ id: string; cwd: string | null }>(
    "SELECT id, cwd FROM conversations WHERE (project_id = ? OR project_id IS NULL) AND cwd IS NOT NULL AND TRIM(cwd) != ''",
    [GLOBAL_PROJECT_ID]
  )
  if (rows.length === 0) return 0

  const updates: Array<{ id: string; projectId: string }> = []
  for (const r of rows) {
    if (!r.cwd) continue
    const normCwd = normalizePathForMatch(r.cwd)
    if (!normCwd) continue
    const matched = roots.find((p) => normCwd === p.norm || normCwd.startsWith(`${p.norm}/`))
    if (matched) {
      updates.push({ id: r.id, projectId: matched.id })
    }
  }
  if (updates.length === 0) return 0

  db.transaction(() => {
    for (const u of updates) {
      db.run('UPDATE conversations SET project_id = ? WHERE id = ?', [u.projectId, u.id])
    }
  })
  return updates.length
}

function inferCodexStateDb(sourcePath: string, codexHome?: string): string | null {
  if (codexHome) {
    const p = join(codexHome, 'state_5.sqlite')
    return existsSync(p) ? p : null
  }
  let dir = dirname(sourcePath)
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, 'state_5.sqlite')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Targeted re-parse and upsert of a single conversation's source file when
 * modified (or when `opts.force` is true). Fails gracefully without throwing
 * if the conversation or its source file no longer exists.
 */
export function refreshSingleConversation(
  db: Db,
  conversationId: string,
  opts: RefreshSingleConversationOptions = {}
): RefreshSingleConversationResult {
  const row = db.get<{
    id: string
    projectId: string
    agentId: string
    externalId: string | null
    sourcePath: string | null
    title: string | null
    cwd: string | null
    updatedAt: string | null
    importedAt: string
  }>(
    'SELECT id, project_id AS "projectId", agent_id AS "agentId", external_id AS "externalId", ' +
      'source_path AS "sourcePath", title, cwd, updated_at AS "updatedAt", imported_at AS "importedAt" ' +
      'FROM conversations WHERE id = ? OR external_id = ? LIMIT 1',
    [conversationId, conversationId]
  )
  if (!row) {
    return { refreshed: false, updated: false, reason: 'not-found' }
  }
  if (!row.sourcePath || !existsSync(row.sourcePath)) {
    return { refreshed: false, updated: false, reason: 'missing-source' }
  }

  const st = statSafe(row.sourcePath)
  if (!st) {
    return { refreshed: false, updated: false, reason: 'missing-source' }
  }

  const agentId = row.agentId as AgentId
  const stamps = getParsedStamps(db)
  const key = agentId === 'zcode' ? `zcode:${row.externalId ?? row.id}` : row.sourcePath
  const existingMs = Date.parse(row.updatedAt ?? row.importedAt) || 0

  if (!opts.force) {
    const stamp = stamps.get(key)
    if (
      stamp &&
      stamp.mtimeMs === st.mtimeMs &&
      stamp.size === st.size &&
      stamp.parser === PARSER_VERSION
    ) {
      return { refreshed: false, updated: false, reason: 'unchanged' }
    }
    if (agentId !== 'zcode' && existingMs > 0 && st.mtimeMs <= existingMs + 1000) {
      return { refreshed: false, updated: false, reason: 'unchanged' }
    }
  }

  try {
    let conv: NormalizedConversation
    switch (agentId) {
      case 'zcode':
        if (!row.externalId) {
          return { refreshed: false, updated: false, reason: 'missing-source' }
        }
        conv = loadZcodeSession(row.sourcePath, row.externalId)
        break
      case 'codex': {
        let regTitle: string | undefined
        const stateDb = inferCodexStateDb(row.sourcePath, opts.codexHome)
        if (stateDb && row.externalId) {
          try {
            regTitle = codexRegistryTitles(stateDb).get(row.externalId)
          } catch {
            /* ignore */
          }
        }
        conv = loadCodexThread(row.sourcePath, regTitle)
        break
      }
      case 'claude-code':
        conv = loadClaudeSession(row.sourcePath)
        break
      case 'antigravity':
        conv = loadAntigravitySession(row.sourcePath, {
          externalId: row.externalId ?? undefined,
          title: row.title ?? undefined,
          cwd: row.cwd ?? undefined
        })
        break
      case 'deepseek-harness':
        conv = loadDeepSeekHarnessSession(row.sourcePath, {
          title: row.title ?? undefined,
          cwd: row.cwd ?? undefined
        })
        break
      case 'kimi-code':
        conv = loadKimiCodeSession(row.sourcePath, {
          externalId: row.externalId ?? undefined,
          title: row.title ?? undefined,
          cwd: row.cwd ?? undefined
        })
        break
      default:
        return { refreshed: false, updated: false, reason: 'unsupported-agent' }
    }

    const cwd = conv.cwd || row.cwd || ''
    const matched = cwd ? resolveProjectByPath(db, cwd) : null
    const targetProjectId =
      row.projectId && row.projectId !== GLOBAL_PROJECT_ID
        ? row.projectId
        : (matched?.id ?? GLOBAL_PROJECT_ID)

    const outcome = importConversation(db, targetProjectId, agentId, conv)
    stamps.set(key, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      empty: outcome.reason === 'empty',
      parser: PARSER_VERSION
    })
    return {
      refreshed: true,
      updated: Boolean(outcome.updated),
      reason: outcome.updated ? 'updated' : 'unchanged'
    }
  } catch (e) {
    console.error(`[conv] refreshSingleConversation ${row.id} failed:`, e)
    return { refreshed: false, updated: false, reason: 'error' }
  }
}
