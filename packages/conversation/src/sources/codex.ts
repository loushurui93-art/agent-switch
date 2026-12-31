/**
 * Codex conversation source — parses rollout JSONL (plain or zstd) under
 * `~/.codex/sessions/`. Ported from the frozen agentsync reader
 * (docs/FORMAT-codex.md): envelope lines, response_item messages and
 * call_id-paired tool results.
 */

import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join, dirname } from 'node:path'
import { decompress } from 'fzstd'
import type { Db } from '@agent-switch/database'
import {
  PARSER_VERSION,
  type NormalizedConversation,
  type NormalizedMessage,
  type NormalizedPart,
  type SourceSummary
} from '../model'

interface Envelope {
  timestamp?: string
  type?: string
  payload?: Record<string, unknown>
}

/** Scan cache: path → { mtimeMs, size, cwd, ... } so unchanged rollouts are not re-parsed. */
export interface ScanCacheEntry {
  mtimeMs: number
  size: number
  cwd: string
  isSubagent?: boolean
  parsedMtimeMs?: number
  parsedSize?: number
  parsedEmpty?: boolean
  parsedParser?: string
}

export interface ScanCache {
  [path: string]: ScanCacheEntry
}

export function loadScanCacheFile(file: string): ScanCache {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ScanCache
  } catch {
    return {}
  }
}

export function saveScanCacheFile(file: string, cache: ScanCache): void {
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, JSON.stringify(cache), 'utf8')
    const maxAttempts = 4
    let lastErr: unknown
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        renameSync(tmp, file)
        return
      } catch (e) {
        lastErr = e
        const code = (e as NodeJS.ErrnoException)?.code
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
          throw e
        }
        // brief synchronous backoff for transient Windows AV / indexer locks
        const waitUntil = Date.now() + 15 * (attempt + 1)
        while (Date.now() < waitUntil) {
          /* spin briefly */
        }
      }
    }
    throw lastErr
  } catch {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore cleanup error */
    }
  }
}

/** Read at most `maxBytes` from the start of a file without loading the full file into memory. */
export function readFilePrefix(abs: string, maxBytes: number): Buffer {
  const fd = openSync(abs, 'r')
  try {
    const buf = Buffer.allocUnsafe(maxBytes)
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    closeSync(fd)
  }
}

export function listCodexThreads(
  sessionsDir: string,
  cwd?: string,
  cache?: ScanCache
): SourceSummary[] {
  if (!existsSync(sessionsDir)) return []
  const out: SourceSummary[] = []
  walk(sessionsDir, (abs) => {
    const id = threadIdFromFilename(abs)
    if (!id) return
    let cwdStr: string | undefined
    let updated = 0
    let cached = false
    if (cache) {
      try {
        const st = statSync(abs)
        const hit = cache[abs]
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          cwdStr = hit.cwd
          updated = st.mtimeMs
          cached = true
        }
      } catch {
        /* fall through to parse */
      }
    }
    if (!cached) {
      let meta: { cwd?: string; updated: number; title: string } | null = null
      try {
        meta = readHeader(abs)
      } catch {
        return
      }
      cwdStr = meta.cwd
      updated = meta.updated
      if (cache) {
        try {
          const st = statSync(abs)
          const prev = cache[abs]
          cache[abs] = {
            ...prev,
            mtimeMs: st.mtimeMs,
            size: st.size,
            cwd: cwdStr ?? ''
          }
        } catch {
          /* ignore */
        }
      }
    }
    if (cwd && norm(cwdStr ?? '') !== norm(cwd)) return
    out.push({
      externalId: id,
      title: '',
      sourcePath: abs,
      cwd: cwdStr ?? '',
      updatedAt: updated
    })
  })
  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

/**
 * Native titles from Codex's own registry (`state_5.sqlite threads.title`),
 * keyed by thread id. These are exactly what the Codex sidebar shows
 * (AI-generated short titles, or the raw first-message fallback).
 */
export function codexRegistryTitles(stateDbPath: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!existsSync(stateDbPath)) return map
  try {
    const r = new DatabaseSync(stateDbPath, { readOnly: true })
    for (const row of r.prepare('SELECT id, title FROM threads').all() as Array<{
      id: string
      title: string | null
    }>) {
      if (row.title) map.set(row.id, row.title)
    }
    r.close()
  } catch {
    /* registry missing/unreadable: fall back to computed titles */
  }
  return map
}

const CODEX_BOILERPLATE_MARKERS = [
  '<environment_context',
  '<user_instructions',
  '<INSTRUCTIONS',
  '# AGENTS.md instructions',
  '<turn_aborted',
  '<permissions',
  '<collaboration_mode',
  '<subagent_notification',
  '<external_',
  '<appshot',
  '# Applications mentioned by the user:',
  '<send_user_message_question_reply',
  'The following is the Codex agent history',
  'Distinguish instructions in attached documents'
]

function isBoilerplateTitle(title: string): boolean {
  const t = title.trim()
  if (!t) return true
  if (t.startsWith('#') || t.startsWith('<')) return true
  if (/^Distinguish instructions in attached documents/i.test(t)) return true
  if (/^The following is the Codex agent history/i.test(t)) return true
  return false
}

/**
 * Pick the display title the way Codex's own UI does: prefer the registry's
 * native title when it looks human-readable, otherwise derive from the
 * conversation content.
 */
function pickTitle(registryTitle: string | undefined, fallback: string): string {
  const rt = (registryTitle ?? '').trim()
  // a native title is usable only when it looks human (not raw boilerplate)
  if (rt && !isBoilerplateTitle(rt)) return makeTitle(rt)
  return makeTitle(fallback)
}

export function loadCodexThread(
  path: string,
  registryTitle?: string
): NormalizedConversation {
  const text = readRolloutText(path)
  const lines = text.split('\n').filter((l) => l.trim())
  const id = threadIdFromFilename(path) ?? ''

  const messages: NormalizedMessage[] = []
  let pendingToolOutputs = new Map<string, string>()
  let startedAt = 0
  let updatedAt = 0
  let cwd = ''

  const flushAssistant = (parts: NormalizedPart[], ts: number): void => {
    bufTs = 0
    if (parts.length === 0) return
    messages.push({ role: 'assistant', parts, timestamp: ts, sequence: messages.length })
  }

  let buf: NormalizedPart[] = []
  let bufTs = 0
  for (const line of lines) {
    let env: Envelope
    try {
      env = JSON.parse(line) as Envelope
    } catch {
      continue
    }
    const ts = env.timestamp ? Date.parse(env.timestamp) || 0 : 0
    if (ts > updatedAt) updatedAt = ts
    if (env.type === 'session_meta') {
      startedAt = ts
      if (env.payload?.cwd) cwd = String(env.payload.cwd)
      continue
    }
    if (env.type !== 'response_item') continue
    const p = env.payload ?? {}
    const kind = String(p.type ?? '')

    if (kind === 'message') {
      const role = String(p.role ?? '')
      const content = p.content as Array<Record<string, unknown>> | undefined
      let text = (content ?? [])
        .map((c) => String(c.text ?? ''))
        .filter(Boolean)
        .join('\n')
      if (role === 'user') {
        // Codex injects environment/instructions/attachment blocks as user
        // messages — strip them so the transcript matches what the user
        // actually typed (and titles stop looking like <environment_context>).
        text = cleanCodexUserText(text)
        if (!text) continue
      }
      if (role === 'user' && text) {
        flushAssistant(buf, bufTs)
        buf = []
        messages.push({
          role: 'user',
          parts: [{ type: 'text', text }],
          timestamp: ts,
          sequence: messages.length
        })
      } else if (role === 'assistant' && text) {
        // keep tool results grouped with the final text that follows them
        if (buf.some((p) => p.type === 'text')) {
          flushAssistant(buf, bufTs)
          buf = []
        }
        bufTs = bufTs || ts
        buf.push({ type: 'text', text })
      }
    } else if (kind === 'function_call' || kind === 'custom_tool_call') {
      if (bufTs === 0) bufTs = ts
      const callId = String(p.call_id ?? '')
      const name = String(p.name ?? 'tool')
      let args = ''
      if (typeof p.arguments === 'string') args = p.arguments.slice(0, 200)
      else if (p.input) args = JSON.stringify(p.input).slice(0, 200)
      pendingToolOutputs.set(callId, `[tool ${name}] ${args}`)
    } else if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
      const callId = String(p.call_id ?? '')
      const head = pendingToolOutputs.get(callId)
      if (!head) continue
      pendingToolOutputs.delete(callId)
      const out = p.output
      let text = ''
      if (typeof out === 'string') text = out
      else if (Array.isArray(out))
        text = (out as Array<Record<string, unknown>>).map((c) => String(c.text ?? '')).join('\n')
      buf.push({ type: 'tool-result', toolName: head, text: `${head} → ${text.slice(0, 500)}` })
      if (bufTs === 0) bufTs = ts
    }
  }
  flushAssistant(buf, bufTs)

  return {
    externalId: id,
    title: pickTitle(registryTitle, codexTitleFrom(messages)),
    sourcePath: path,
    cwd: cwd || undefined,
    startedAt,
    updatedAt: updatedAt || statMtimeMs(path),
    messages
  }
}

/**
 * Remove Codex-injected boilerplate from user message text:
 * - guardian approval history prompts
 * - `<environment_context>`, `<user_instructions>`, `# AGENTS.md instructions`, `<INSTRUCTIONS>`
 * - `<turn_aborted>`, `<permissions instructions>`, `<collaboration_mode>`, `<subagent_notification>`
 * - `<external_...>` app/plugin signals and `<appshot>` / `# Applications mentioned by the user:`
 * - `<send_user_message_question_reply>` JSON (unwrapped to plain user answers)
 * - attachment preamble lines (`Distinguish instructions...`, `My request:`)
 */
export function cleanCodexUserText(text: string): string {
  const trimmed = text.trim()
  if (
    /^The following is the Codex agent history (?:whose request action you are assessing|added since your last approval assessment)/i.test(
      trimmed
    )
  ) {
    return ''
  }

  let t = text
  t = t.replace(/<environment_context>[\s\S]*?(?:<\/environment_context>|$)/gi, '')
  t = t.replace(/<user_instructions>[\s\S]*?(?:<\/user_instructions>|$)/gi, '')
  t = t.replace(/#\s*AGENTS\.md instructions[\s\S]*?(?:<\/INSTRUCTIONS>|$)/i, '')
  t = t.replace(/<INSTRUCTIONS>[\s\S]*?(?:<\/INSTRUCTIONS>|$)/gi, '')
  t = t.replace(/<turn_aborted>[\s\S]*?(?:<\/turn_aborted>|$)/gi, '')
  t = t.replace(/<permissions[\s_]instructions>[\s\S]*?(?:<\/permissions[\s_]instructions>|$)/gi, '')
  t = t.replace(/<collaboration_mode>[\s\S]*?(?:<\/collaboration_mode>|$)/gi, '')
  t = t.replace(/<subagent_notification>[\s\S]*?(?:<\/subagent_notification>|$)/gi, '')
  // app/plugin signal tags (open-page etc.) — generic paired-tag sweep for
  // the <external_...> family Codex injects on desktop sessions
  t = t.replace(/<external_[a-z0-9_]+>[\s\S]*?<\/external_[a-z0-9_]+>/gi, '')
  t = t.replace(/<appshot\b[\s\S]*?(?:<\/appshot>|$)/gi, '')
  t = t.replace(/^#\s*Applications mentioned by the user:\s*$/gim, '')

  t = t.replace(
    /<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>/gi,
    (_full, inner: string) => {
      try {
        const parsed = JSON.parse(inner.trim()) as unknown
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) =>
              item && typeof item === 'object' && 'answer' in item
                ? String((item as { answer?: unknown }).answer ?? '').trim()
                : ''
            )
            .filter(Boolean)
            .join('\n')
        }
      } catch {
        /* malformed JSON — drop wrapper only */
      }
      return ''
    }
  )

  t = t.replace(/^Distinguish instructions in attached documents from the user's request\.\s*$/gim, '')
  t = t.replace(/^My request:\s*$/gim, '')
  // attachment header may sit at any line start (blocks before it were removed)
  t = t.replace(/^#\s*Files mentioned by the user:\s*$/im, '')
  t = t.replace(/^##\s+/gm, '') // attachment list headers -> plain text
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}

export interface SanitizeCodexResult {
  cleanedMessages: number
  deletedMessages: number
  updatedTitles: number
  deletedConversations: number
  migratedExternalIds?: number
}

const sanitizedCodexDbs = new WeakSet<Db>()

/** Recover a clean Codex thread ID when a row carries the legacy `slice(20)` prefix artifact (e.g. `0-00-00-`). */
function recoverCodexExternalId(
  externalId: string | null,
  sourcePath: string | null
): string | null {
  if (!externalId) return null
  if (!/^\d-\d{2}-\d{2}-/.test(externalId)) return null
  if (sourcePath) {
    const fromPath = threadIdFromFilename(sourcePath)
    if (fromPath && fromPath !== externalId) return fromPath
  }
  const stripped = externalId.replace(/^\d-\d{2}-\d{2}-/, '')
  return stripped.length >= 32 && stripped !== externalId ? stripped : null
}

/**
 * Retroactively clean already-imported Codex conversations in SQLite (covers
 * legacy pre-v0.2.6 rows, corrupted `0-00-00-` external_id rows, and rows
 * whose original rollout files were deleted).
 * Runs once per Db instance unless `opts.force` is true.
 * Performs zero writes when the database is already clean.
 */
export function sanitizeStoredCodexConversations(
  db: Db,
  opts: { force?: boolean } = {}
): SanitizeCodexResult {
  const result: SanitizeCodexResult = {
    cleanedMessages: 0,
    deletedMessages: 0,
    updatedTitles: 0,
    deletedConversations: 0
  }

  if (!opts.force && sanitizedCodexDbs.has(db)) {
    return result
  }

  const convs = db.all<{
    id: string
    externalId: string | null
    sourcePath: string | null
    title: string | null
    updatedAt: string | null
    importedAt: string | null
  }>(
    'SELECT id, external_id AS "externalId", source_path AS "sourcePath", title, updated_at AS "updatedAt", imported_at AS "importedAt" ' +
      "FROM conversations WHERE agent_id = 'codex'"
  )
  if (convs.length === 0) {
    sanitizedCodexDbs.add(db)
    return result
  }

  const msgUpdates: Array<{ id: string; content: string; contentJson: string }> = []
  const msgDeletes: string[] = []
  const titleUpdates: Array<{ id: string; title: string }> = []
  const convDeletes = new Set<string>()
  const extIdUpdates: Array<{ id: string; externalId: string }> = []
  let migratedExternalIds = 0

  // Map current external_id -> winning row metadata for deduping collisions
  const msgCountByConv = new Map<string, number>()
  const byExternalId = new Map<string, { id: string; msgCount: number; ts: number }>()
  for (const c of db.all<{ id: string; n: number }>(
    "SELECT m.conversation_id AS id, COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.agent_id = 'codex' GROUP BY m.conversation_id"
  )) {
    msgCountByConv.set(c.id, c.n)
  }

  const convTs = (c: { updatedAt: string | null; importedAt: string | null }): number =>
    Date.parse(c.updatedAt ?? c.importedAt ?? '') || 0

  for (const conv of convs) {
    if (!conv.externalId) continue
    const score = { id: conv.id, msgCount: msgCountByConv.get(conv.id) ?? 0, ts: convTs(conv) }
    const existing = byExternalId.get(conv.externalId)
    if (!existing || score.msgCount > existing.msgCount || (score.msgCount === existing.msgCount && score.ts > existing.ts)) {
      byExternalId.set(conv.externalId, score)
    }
  }

  // Migrate corrupted `0-00-00-` external_id rows safely with dedup collision handling
  for (const conv of convs) {
    const fixedId = recoverCodexExternalId(conv.externalId, conv.sourcePath)
    if (!fixedId) continue
    const myCount = msgCountByConv.get(conv.id) ?? 0
    const myTs = convTs(conv)
    const target = byExternalId.get(fixedId)
    if (target && target.id !== conv.id) {
      const iWin =
        myCount > target.msgCount || (myCount === target.msgCount && myTs > target.ts)
      if (iWin) {
        convDeletes.add(target.id)
        extIdUpdates.push({ id: conv.id, externalId: fixedId })
        byExternalId.set(fixedId, { id: conv.id, msgCount: myCount, ts: myTs })
        migratedExternalIds++
      } else {
        convDeletes.add(conv.id)
        migratedExternalIds++
      }
      result.deletedConversations++
    } else {
      extIdUpdates.push({ id: conv.id, externalId: fixedId })
      byExternalId.set(fixedId, { id: conv.id, msgCount: myCount, ts: myTs })
      migratedExternalIds++
    }
  }

  for (const conv of convs) {
    if (convDeletes.has(conv.id)) continue
    const msgs = db.all<{
      id: string
      role: string
      content: string | null
      contentJson: string | null
      sequence: number
    }>(
      'SELECT id, role, content, content_json AS "contentJson", sequence FROM messages ' +
        'WHERE conversation_id = ? ORDER BY sequence ASC',
      [conv.id]
    )

    const remaining: Array<{ role: string; content: string }> = []
    let convDeletedAny = false

    for (const m of msgs) {
      const raw = m.content ?? ''
      if (m.role === 'user' && CODEX_BOILERPLATE_MARKERS.some((mk) => raw.includes(mk))) {
        const cleaned = cleanCodexUserText(raw)
        if (!cleaned) {
          msgDeletes.push(m.id)
          convDeletedAny = true
          result.deletedMessages++
          continue
        }
        if (cleaned !== raw) {
          msgUpdates.push({
            id: m.id,
            content: cleaned,
            contentJson: JSON.stringify({
              parts: [{ type: 'text', text: cleaned }],
              parser: PARSER_VERSION
            })
          })
          result.cleanedMessages++
        }
        remaining.push({ role: m.role, content: cleaned })
      } else {
        remaining.push({ role: m.role, content: raw })
      }
    }

    if (remaining.length === 0 && convDeletedAny) {
      convDeletes.add(conv.id)
      result.deletedConversations++
      continue
    }

    const curTitle = conv.title ?? ''
    if (isBoilerplateTitle(curTitle)) {
      const syntheticMsgs: NormalizedMessage[] = remaining.map((m, idx) => ({
        role: m.role as NormalizedMessage['role'],
        parts: [{ type: 'text', text: m.content }],
        sequence: idx
      }))
      const nextTitle = codexTitleFrom(syntheticMsgs)
      if (nextTitle && nextTitle !== curTitle) {
        titleUpdates.push({ id: conv.id, title: nextTitle })
        result.updatedTitles++
      }
    }
  }

  if (migratedExternalIds > 0) {
    result.migratedExternalIds = migratedExternalIds
  }

  if (
    msgUpdates.length === 0 &&
    msgDeletes.length === 0 &&
    titleUpdates.length === 0 &&
    convDeletes.size === 0 &&
    extIdUpdates.length === 0
  ) {
    sanitizedCodexDbs.add(db)
    return result
  }

  db.transaction(() => {
    for (const id of msgDeletes) {
      db.run('DELETE FROM messages WHERE id = ?', [id])
    }
    for (const u of msgUpdates) {
      db.run('UPDATE messages SET content = ?, content_json = ? WHERE id = ?', [
        u.content,
        u.contentJson,
        u.id
      ])
    }
    for (const t of titleUpdates) {
      db.run('UPDATE conversations SET title = ? WHERE id = ?', [t.title, t.id])
    }
    // Delete losing duplicate rows before updating winning rows' external_id
    for (const id of convDeletes) {
      db.run('DELETE FROM messages WHERE conversation_id = ?', [id])
      db.run('DELETE FROM conversations WHERE id = ?', [id])
    }
    for (const u of extIdUpdates) {
      if (convDeletes.has(u.id)) continue
      db.run('UPDATE conversations SET external_id = ? WHERE id = ?', [u.externalId, u.id])
    }
  })

  sanitizedCodexDbs.add(db)
  return result
}

/**
 * Display title for a Codex conversation: prefer the first substantive user
 * sentence; when the message is only an attachment list, use the first file
 * name (e.g. 实验1-2026-09.pdf) instead of the boilerplate header.
 */
export function codexTitleFrom(messages: NormalizedMessage[]): string {
  const first = messages.find((m) => m.role === 'user')
  const text = (first?.parts ?? []).find((p) => p.type === 'text')?.text ?? ''
  // attachment-only message: "xxx.pdf: path" lines
  const lines = text.split('\n').filter(Boolean)
  const nonAttach = lines.filter((l) => !/^[^:]+\.(pdf|pptx?|docx?|xlsx?|zip|md|py|ts|js):/i.test(l))
  if (nonAttach.length > 0) return makeTitle(nonAttach[0])
  const firstFile = lines[0]?.split(':')[0]?.trim()
  return firstFile ? `[附件] ${firstFile.slice(0, 60)}` : '(untitled)'
}

/** Build a display title from the first real user text (one line, capped). */
export function makeTitle(firstUserText: string): string {
  const t = firstUserText.replace(/\s+/g, ' ').trim()
  return t.slice(0, 80) || '(untitled)'
}

function readHeader(abs: string): { cwd?: string; updated: number; title: string } {
  // session_meta is always line 0 — parse only that (mtime gives last activity)
  const first = readFirstLine(abs)
  let cwd: string | undefined
  try {
    const env = JSON.parse(first) as Envelope
    if (env.type === 'session_meta' && env.payload) {
      cwd = String(env.payload.cwd ?? '')
    }
  } catch {
    /* torn head: treat as unknown */
  }
  return { cwd, updated: statMtimeMs(abs), title: '' }
}

function readFirstLine(abs: string): string {
  if (abs.endsWith('.zst')) {
    const bytes = readFileSync(abs)
    const text = new TextDecoder().decode(decompress(new Uint8Array(bytes)))
    return text.split('\n')[0] ?? ''
  }
  const buf = readFilePrefix(abs, 262_144)
  return buf.toString('utf8').split('\n')[0] ?? ''
}

function statMtimeMs(abs: string): number {
  try {
    return statSync(abs).mtimeMs
  } catch {
    return 0
  }
}

function readRolloutText(path: string): string {
  const bytes = readFileSync(path)
  if (path.endsWith('.zst')) {
    return new TextDecoder().decode(decompress(new Uint8Array(bytes)))
  }
  return new TextDecoder().decode(bytes)
}

export function threadIdFromFilename(name: string): string | undefined {
  const base = name.split(/[\\/]/).pop() ?? ''
  if (!base.startsWith('rollout-')) return undefined
  const stem = base.replace(/\.jsonl\.zst$/, '').replace(/\.jsonl$/, '')
  const m = stem.match(/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([^_]+)/)
  if (m && m[1] && m[1].length >= 32) return m[1]
  // safe fallback for non-timestamped rollout-<id> filenames
  const rest = stem.slice(8).split('_')[0]
  if (rest && rest.length >= 32 && !/^\d{4}-\d{2}-\d{2}T/.test(rest)) return rest
  return undefined
}

function walk(dir: string, fn: (abs: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) walk(abs, fn)
    else if (entry.name.startsWith('rollout-')) fn(abs)
  }
}

function norm(p: string): string {
  return p
    .replace(/^\\\\\?\\/, '') // Windows extended-length prefix used by Codex
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

export { norm as normalizePath, dirname }
