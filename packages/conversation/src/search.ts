/**
 * Full-text search over imported messages (guide §7.4, §11). Results carry
 * the snippet, project, agent, conversation title, time and source file.
 *
 * The FTS5 index uses the trigram tokenizer (CJK-friendly); queries shorter
 * than three characters fall back to a LIKE scan, which is fine at the
 * message volumes a single machine produces.
 */

import type { Db } from '@agent-switch/database'
import { getProject, normalizePathForMatch } from '@agent-switch/core'
import { GLOBAL_PROJECT_ID, appError } from '@agent-switch/shared'

export interface SearchHit {
  snippet: string
  role: string
  timestamp: string | null
  conversationId: string
  conversationTitle: string | null
  externalId: string | null
  agentId: string
  projectId: string
  sourcePath: string | null
  cwd: string | null
  updatedAt: string | null
}

const JOINED_COLUMNS = `m.role, m.timestamp,
         c.id AS conversationId, c.title AS conversationTitle,
         c.external_id AS externalId, c.agent_id AS agentId,
         c.project_id AS projectId, c.source_path AS sourcePath,
         c.cwd AS cwd, COALESCE(c.updated_at, c.started_at, c.imported_at) AS updatedAt`

export interface SearchFilters {
  projectId?: string
  agentId?: string
  /** only messages newer than this many days */
  sinceDays?: number
  limit?: number
  /** Return at most one hit per conversation (best/first match). */
  dedupeByConversation?: boolean
  /** Alias for MCP/external callers using snake_case. */
  dedupe_by_conversation?: boolean
  /** Filter hits to conversations whose normalized cwd matches or is inside this prefix. */
  cwdPrefix?: string
}

export interface SearchOptions extends SearchFilters {
  query: string
}

const FTS_OPERATORS = new Set(['AND', 'OR', 'NOT', 'NEAR'])

/**
 * Split a user search query into safe literal terms for FTS5 trigram / LIKE:
 * strips quotes, brackets, operators, and punctuation that could otherwise
 * cause FTS5 syntax errors while keeping CJK, identifiers, and mixed terms.
 */
export function tokenizeSearchQuery(raw: string): string[] {
  const cleaned = raw
    .replace(/["'`:;()[\]{}*^+~!?=<>|\\,/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return []
  const parts = cleaned
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, '').trim())
    .filter(Boolean)
  if (parts.length > 1) {
    const nonOps = parts.filter((t) => !FTS_OPERATORS.has(t.toUpperCase()))
    if (nonOps.length > 0) return nonOps
  }
  return parts
}

function quoteFtsToken(token: string): string {
  return `"${token.replace(/"/g, '""')}"`
}

function escapeLike(token: string): string {
  return token.replace(/[\\%_]/g, (c) => `\\${c}`)
}

function looksLikeRawJsonEnvelope(text: string): boolean {
  const t = text.trimStart()
  if (!t.startsWith('{')) return false
  return t.includes('"parts"') || t.includes('"type":"text"') || t.includes('"parser":')
}

function extractTextFromContentJson(contentJson: string | null): string {
  if (!contentJson) return ''
  try {
    const parsed = JSON.parse(contentJson) as {
      parts?: Array<{ type?: string; text?: string }>
      text?: string
    }
    if (Array.isArray(parsed?.parts)) {
      return parsed.parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n')
    }
    if (typeof parsed?.text === 'string') return parsed.text
  } catch {
    /* invalid or truncated json */
  }
  return ''
}

/** Resolve safe plain text for snippet slicing without cutting raw JSON envelopes. */
export function extractCleanSnippetText(
  content: string | null,
  contentJson: string | null
): string {
  if (content && !looksLikeRawJsonEnvelope(content)) {
    return content
  }
  const fromJson = extractTextFromContentJson(contentJson ?? content)
  if (fromJson) return fromJson
  if (!content) return ''
  return content.replace(/\\n/g, ' ').replace(/\\"/g, '"')
}

function filterClauses(
  opts: SearchFilters
): { where: string; params: (string | number)[] } {
  const conds: string[] = []
  const params: (string | number)[] = []
  if (opts.projectId) {
    conds.push('c.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.agentId) {
    conds.push('c.agent_id = ?')
    params.push(opts.agentId)
  }
  if (opts.sinceDays) {
    const since = new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString()
    conds.push('m.timestamp >= ?')
    params.push(since)
  }
  return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params }
}

function conversationFilterClauses(
  opts: SearchFilters
): { where: string; params: (string | number)[] } {
  const conds: string[] = []
  const params: (string | number)[] = []
  if (opts.projectId) {
    conds.push('c.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.agentId) {
    conds.push('c.agent_id = ?')
    params.push(opts.agentId)
  }
  if (opts.sinceDays) {
    const since = new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString()
    conds.push('COALESCE(c.updated_at, c.started_at, c.imported_at) >= ?')
    params.push(since)
  }
  return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params }
}

function matchesCwdPrefix(cwd: string | null, normPrefix: string): boolean {
  if (!normPrefix) return true
  const c = normalizePathForMatch(cwd ?? '')
  if (!c) return false
  return c === normPrefix || c.startsWith(`${normPrefix}/`)
}

function dedupeHits(rows: SearchHit[], limit: number): SearchHit[] {
  const seen = new Set<string>()
  const out: SearchHit[] = []
  for (const r of rows) {
    if (seen.has(r.conversationId)) continue
    seen.add(r.conversationId)
    out.push(r)
    if (out.length >= limit) break
  }
  return out
}

function highlightAllTokens(text: string, tokens: string[]): string {
  let out = text
  for (const tok of tokens) {
    if (!tok) continue
    const idx = out.toLowerCase().indexOf(tok.toLowerCase())
    if (idx >= 0) {
      out = `${out.slice(0, idx)}[${out.slice(idx, idx + tok.length)}]${out.slice(idx + tok.length)}`
    }
  }
  return out
}

function makeSnippet(content: string | null, tokensOrQuery: string | string[]): string {
  if (!content) return ''
  const tokens = Array.isArray(tokensOrQuery) ? tokensOrQuery : [tokensOrQuery]
  const lower = content.toLowerCase()
  let bestIdx = -1
  let bestLen = 0
  for (const tok of tokens) {
    if (!tok) continue
    const i = lower.indexOf(tok.toLowerCase())
    if (i >= 0 && (bestIdx < 0 || i < bestIdx)) {
      bestIdx = i
      bestLen = tok.length
    }
  }
  if (bestIdx < 0) return content.slice(0, 80)
  const start = Math.max(0, bestIdx - 20)
  const end = Math.min(content.length, bestIdx + bestLen + 60)
  const slice = content.slice(start, end)
  return `${start > 0 ? '…' : ''}${highlightAllTokens(slice, tokens)}${end < content.length ? '…' : ''}`
}

function searchTitleHits(
  db: Db,
  opts: SearchFilters,
  tokens: string[],
  normPrefix: string,
  scanLimit: number
): SearchHit[] {
  const { where, params } = conversationFilterClauses(opts)
  const titleConds = tokens.map(() => "c.title LIKE ? ESCAPE '\\'").join(' AND ')
  const titleParams = tokens.map((t) => `%${escapeLike(t)}%`)
  const fullWhere = where ? `${where} AND ${titleConds}` : `WHERE ${titleConds}`

  const rows = db.all<SearchHit>(
    `SELECT COALESCE(c.title, '') AS snippet,
            'title' AS role,
            COALESCE(c.updated_at, c.started_at, c.imported_at) AS timestamp,
            c.id AS conversationId, c.title AS conversationTitle,
            c.external_id AS externalId, c.agent_id AS agentId,
            c.project_id AS projectId, c.source_path AS sourcePath,
            c.cwd AS cwd, COALESCE(c.updated_at, c.started_at, c.imported_at) AS updatedAt
     FROM conversations c
     ${fullWhere}
     ORDER BY COALESCE(c.updated_at, c.started_at, c.imported_at) DESC
     LIMIT ?`,
    [...params, ...titleParams, scanLimit]
  )
  return rows
    .filter((r) => matchesCwdPrefix(r.cwd, normPrefix))
    .map((r) => ({ ...r, snippet: makeSnippet(r.conversationTitle ?? r.snippet, tokens) }))
}

export function searchMessages(db: Db, opts: SearchOptions): SearchHit[] {
  const limit = Math.min(opts.limit ?? 50, 200)
  const dedupe = Boolean(opts.dedupeByConversation || opts.dedupe_by_conversation)
  const normPrefix = opts.cwdPrefix ? normalizePathForMatch(opts.cwdPrefix) : ''
  const scanLimit =
    dedupe || normPrefix ? Math.min(limit * 20, 2000) : limit
  const q = opts.query.trim()
  if (!q) return []

  const tokens = tokenizeSearchQuery(q)
  if (tokens.length === 0) return []

  const ftsTokens = tokens.filter((t) => [...t].length >= 3)
  const shortTokens = tokens.filter((t) => [...t].length < 3)

  // Title matches are always collected so conversations matching by title are
  // included and prioritized ahead of body-only hits.
  const titleHits = searchTitleHits(db, opts, tokens, normPrefix, Math.min(scanLimit, 200))
  const titleConvIds = new Set(titleHits.map((h) => h.conversationId))

  let bodyHits: SearchHit[] = []

  if (ftsTokens.length > 0) {
    const matchExpr = ftsTokens.map(quoteFtsToken).join(' ')
    const { where, params } = filterClauses(opts)
    const extraConds: string[] = ['messages_fts MATCH ?']
    const extraParams: (string | number)[] = [matchExpr]
    for (const st of shortTokens) {
      extraConds.push("m.content LIKE ? ESCAPE '\\'")
      extraParams.push(`%${escapeLike(st)}%`)
    }
    const sqlWhere = where
      ? `${where} AND ${extraConds.join(' AND ')}`
      : `WHERE ${extraConds.join(' AND ')}`
    const raw = db.all<SearchHit & { content: string | null; contentJson: string | null }>(
      `SELECT snippet(messages_fts, 0, '[', ']', '…', 16) AS snippet,
              m.content, m.content_json AS contentJson,
              ${JOINED_COLUMNS}
       FROM messages_fts f
       JOIN messages m ON m.rowid = f.rowid
       JOIN conversations c ON c.id = m.conversation_id
       ${sqlWhere}
       ORDER BY rank
       LIMIT ?`,
      [...params, ...extraParams, scanLimit]
    )
    bodyHits = raw
      .filter((r) => matchesCwdPrefix(r.cwd, normPrefix))
      .map(({ content, contentJson, snippet, ...r }) => {
        const safeSnippet =
          !snippet || looksLikeRawJsonEnvelope(snippet)
            ? makeSnippet(extractCleanSnippetText(content, contentJson), tokens)
            : snippet
        return { ...r, snippet: safeSnippet }
      })
  } else {
    // All tokens are < 3 chars: LIKE scan with content_json-aware snippets
    const { where, params } = filterClauses(opts)
    const likeConds = tokens.map(() => "m.content LIKE ? ESCAPE '\\'").join(' AND ')
    const likeParams = tokens.map((t) => `%${escapeLike(t)}%`)
    const likeWhere = where ? `${where} AND ${likeConds}` : `WHERE ${likeConds}`
    const orderBy = dedupe
      ? 'COALESCE(c.updated_at, c.started_at, c.imported_at) DESC, m.timestamp DESC'
      : 'm.timestamp DESC'
    const rows = db.all<SearchHit & { content: string | null; contentJson: string | null }>(
      `SELECT m.content, m.content_json AS contentJson, ${JOINED_COLUMNS}
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       ${likeWhere}
       ORDER BY ${orderBy}
       LIMIT ?`,
      [...params, ...likeParams, scanLimit]
    )
    bodyHits = rows
      .filter((r) => matchesCwdPrefix(r.cwd, normPrefix))
      .map(({ content, contentJson, ...r }) => ({
        ...r,
        snippet: makeSnippet(extractCleanSnippetText(content, contentJson), tokens)
      }))
  }

  // Prioritize conversations whose title matched the query while preserving
  // body hits (including rich message snippets for title-matched conversations).
  const bodyByTitleFirst: SearchHit[] = []
  const bodyOther: SearchHit[] = []
  const bodyConvIds = new Set<string>()
  for (const h of bodyHits) {
    bodyConvIds.add(h.conversationId)
    if (titleConvIds.has(h.conversationId)) bodyByTitleFirst.push(h)
    else bodyOther.push(h)
  }
  const titleOnlyHits = titleHits.filter((h) => !bodyConvIds.has(h.conversationId))
  const combined = [...bodyByTitleFirst, ...titleOnlyHits, ...bodyOther]

  return dedupe ? dedupeHits(combined, limit) : combined.slice(0, limit)
}

export interface ConversationRow {
  id: string
  projectId: string
  agentId: string
  externalId: string | null
  title: string | null
  sourcePath: string | null
  cwd: string | null
  startedAt: string | null
  updatedAt: string | null
  importedAt: string
  messageCount: number
}

const CONVERSATION_SELECT = `SELECT c.id, c.project_id AS "projectId", c.agent_id AS "agentId",
            c.external_id AS "externalId", c.title, c.source_path AS "sourcePath",
            c.cwd, c.started_at AS "startedAt", c.updated_at AS "updatedAt",
            c.imported_at AS "importedAt",
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS messageCount
     FROM conversations c`

export function listConversations(db: Db, projectId: string): ConversationRow[] {
  return db.all<ConversationRow>(
    `${CONVERSATION_SELECT} WHERE c.project_id = ? ORDER BY COALESCE(c.updated_at, c.started_at, c.imported_at) DESC`,
    [projectId]
  )
}

export interface RecentConversationsFilter {
  projectId?: string
  cwdPrefix?: string
  agentId?: string
  query?: string
  sinceDays?: number
  limit?: number
}

export function listRecentConversations(
  db: Db,
  opts: RecentConversationsFilter = {}
): ConversationRow[] {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 500)
  const conds: string[] = []
  const params: (string | number)[] = []

  if (opts.projectId) {
    conds.push('c.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.agentId) {
    conds.push('c.agent_id = ?')
    params.push(opts.agentId)
  }
  if (opts.sinceDays) {
    const since = new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString()
    conds.push('COALESCE(c.updated_at, c.started_at, c.imported_at) >= ?')
    params.push(since)
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  // Fetch a broader set when filtering in JS by normalized cwd or query.
  const sqlLimit = opts.cwdPrefix || opts.query ? Math.max(limit * 10, 500) : limit
  const rows = db.all<ConversationRow>(
    `${CONVERSATION_SELECT} ${where} ORDER BY COALESCE(c.updated_at, c.started_at, c.imported_at) DESC LIMIT ?`,
    [...params, sqlLimit]
  )

  const normPrefix = opts.cwdPrefix ? normalizePathForMatch(opts.cwdPrefix) : ''
  const q = opts.query?.trim().toLowerCase() ?? ''

  return rows
    .filter((r) => {
      if (normPrefix) {
        const c = normalizePathForMatch(r.cwd ?? '')
        if (!c || (c !== normPrefix && !c.startsWith(`${normPrefix}/`))) return false
      }
      if (q) {
        const hay = `${r.title ?? ''}\n${r.cwd ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    .slice(0, limit)
}

export function getConversation(db: Db, idOrExternalId: string): ConversationRow | null {
  return (
    db.get<ConversationRow>(
      `${CONVERSATION_SELECT} WHERE c.id = ? OR c.external_id = ? LIMIT 1`,
      [idOrExternalId, idOrExternalId]
    ) ?? null
  )
}

/** Re-assign a conversation between `__global__` and a managed project. */
export function assignConversationProject(
  db: Db,
  conversationId: string,
  projectId: string
): ConversationRow {
  const conv = getConversation(db, conversationId)
  if (!conv) {
    throw appError('INVALID_INPUT', `conversation ${conversationId} not found`)
  }
  if (projectId !== GLOBAL_PROJECT_ID) {
    getProject(db, projectId)
  }
  db.run('UPDATE conversations SET project_id = ? WHERE id = ?', [projectId, conv.id])
  return getConversation(db, conv.id)!
}

export interface MessageRow {
  id: string
  role: string
  content: string | null
  sequence: number
  timestamp: string | null
}

export function listMessages(db: Db, conversationId: string): MessageRow[] {
  return db.all<MessageRow>(
    `SELECT id, role, content, sequence, timestamp
     FROM messages WHERE conversation_id = ? ORDER BY sequence`,
    [conversationId]
  )
}

export interface MessageSliceOptions {
  mode?: 'tail' | 'head'
  limit?: number
  offset?: number
  includeTools?: boolean
  maxCharsPerMessage?: number
}

export interface SlicedMessage {
  id: string
  role: string
  content: string
  sequence: number
  timestamp: string | null
  truncated?: boolean
}

export interface MessageSliceResult {
  totalMessages: number
  returnedCount: number
  hasMoreBefore: boolean
  hasMoreAfter: boolean
  messages: SlicedMessage[]
}

function stripToolLines(content: string): string {
  const kept = content
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      if (/^\[tool\s+.+?\]/.test(t)) return false
      if (/^→\s/.test(t) || t === '→') return false
      return true
    })
    .join('\n')
    .trim()
  return kept || '[tool calls omitted; pass include_tools=true to inspect]'
}

export function listMessagesSlice(
  db: Db,
  conversationId: string,
  opts: MessageSliceOptions = {}
): MessageSliceResult {
  const mode = opts.mode ?? 'tail'
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100)
  const offset = Math.max(opts.offset ?? 0, 0)
  const includeTools = opts.includeTools === true
  const maxChars = Math.min(Math.max(opts.maxCharsPerMessage ?? 4000, 200), 20_000)

  const totalRow = db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?',
    [conversationId]
  )
  const totalMessages = totalRow?.n ?? 0

  const rawRows = db.all<MessageRow>(
    `SELECT id, role, content, sequence, timestamp
     FROM messages WHERE conversation_id = ?
     ORDER BY sequence ${mode === 'tail' ? 'DESC' : 'ASC'}
     LIMIT ? OFFSET ?`,
    [conversationId, limit, offset]
  )
  const ordered = mode === 'tail' ? [...rawRows].reverse() : rawRows

  const messages: SlicedMessage[] = ordered.map((m) => {
    let text = m.content ?? ''
    if (!includeTools && text) {
      text = stripToolLines(text)
    }
    let truncated = false
    if (text.length > maxChars) {
      const origLen = text.length
      text = `${text.slice(0, maxChars)}\n… [truncated, original length ${origLen} chars]`
      truncated = true
    }
    return truncated
      ? { id: m.id, role: m.role, content: text, sequence: m.sequence, timestamp: m.timestamp, truncated }
      : { id: m.id, role: m.role, content: text, sequence: m.sequence, timestamp: m.timestamp }
  })

  const hasMoreBefore =
    mode === 'tail' ? offset + rawRows.length < totalMessages : offset > 0
  const hasMoreAfter =
    mode === 'tail' ? offset > 0 : offset + rawRows.length < totalMessages

  return {
    totalMessages,
    returnedCount: messages.length,
    hasMoreBefore,
    hasMoreAfter,
    messages
  }
}
