/**
 * Kimi Code conversation source — reads `~/.kimi-code/` (Kimi Code Desktop /
 * CLI v2) and legacy `~/.kimi/` (Python `kimi-cli`) strictly read-only.
 *
 * Verified facts (Kimi Code Desktop v1.6.0 on this machine + docs):
 * - v2 layout:
 *   - `<home>/projects.json`: `{ projects: { "<wm_id>": { root, name } }, deleted_project_ids: [] }`
 *   - `<home>/session_index.jsonl`: `{ sessionId, sessionDir, workDir }`
 *   - `<home>/sessions/<ws-id>/<session-id>/state.json`
 *   - `<home>/sessions/<ws-id>/<session-id>/agents/main/wire.jsonl`
 *   - Ignore `.index-cache`, `.index-dirty`, and non-`main` subagent dirs.
 * - Legacy layout:
 *   - `<legacyHome>/kimi.json`: `{ work_dirs: [...] }`
 *   - `<legacyHome>/sessions/<md5-or-dir>/<session-id>/context.jsonl`
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  NormalizedConversation,
  NormalizedMessage,
  NormalizedPart,
  SourceSummary
} from '../model'
import { makeTitle, normalizePath, readFilePrefix, type ScanCache } from './codex'

const SKIPPED_ORIGIN_KINDS = new Set([
  'injection',
  'skill_activation',
  'task',
  'system',
  'compaction'
])

const SYNTHETIC_PREFIXES = [
  '<system-reminder>',
  '<notification ',
  'Skill tool loaded instructions'
]

const ATTACHED_FILE_RE = /^Attached file "([^"]+)" \([^)]*\):.*$/s

interface StateJsonMeta {
  id?: string
  cwd?: string
  title?: string
  archived?: boolean
  lastPrompt?: string
  createdAt?: number
  updatedAt?: number
}

interface SessionIndexEntry {
  sessionId: string
  sessionDir: string
  workDir: string
}

function isSyntheticText(text: string): boolean {
  const t = text.trimStart()
  return SYNTHETIC_PREFIXES.some((prefix) => t.startsWith(prefix))
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function md5Hex(input: string): string {
  return createHash('md5').update(input).digest('hex')
}

function isExistingDir(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory()
  } catch {
    return false
  }
}

function readJsonSafe<T>(p: string): T | null {
  try {
    const raw = readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function readStateJson(sessionDir: string): StateJsonMeta | null {
  const p = join(sessionDir, 'state.json')
  if (!existsSync(p)) return null
  return readJsonSafe<StateJsonMeta>(p)
}

function readSessionIndex(kimiHome: string): Map<string, SessionIndexEntry> {
  const p = join(kimiHome, 'session_index.jsonl')
  const map = new Map<string, SessionIndexEntry>()
  if (!existsSync(p)) return map
  try {
    const lines = readFileSync(p, 'utf8').split(/\r?\n/)
    for (const ln of lines) {
      if (!ln.trim()) continue
      try {
        const obj = JSON.parse(ln) as Partial<SessionIndexEntry>
        if (obj.sessionId) {
          map.set(String(obj.sessionId), {
            sessionId: String(obj.sessionId),
            sessionDir: String(obj.sessionDir ?? ''),
            workDir: String(obj.workDir ?? '')
          })
        }
      } catch {
        /* ignore bad index line */
      }
    }
  } catch {
    /* ignore unreadable index */
  }
  return map
}

function readWorkspaceRoots(kimiHome: string): Map<string, { root: string; name: string }> {
  const p = join(kimiHome, 'projects.json')
  const map = new Map<string, { root: string; name: string }>()
  if (!existsSync(p)) return map
  const parsed = readJsonSafe<{
    projects?: Record<string, { root?: string; name?: string }>
    deleted_project_ids?: string[]
  }>(p)
  if (!parsed?.projects) return map
  const deleted = new Set(parsed.deleted_project_ids ?? [])
  for (const [id, entry] of Object.entries(parsed.projects)) {
    if (deleted.has(id)) continue
    const root = String(entry?.root ?? '').trim()
    const name = String(entry?.name ?? '').trim()
    if (root) map.set(id, { root, name })
  }
  return map
}

function readLegacyWorkDirs(kimiHome: string): Map<string, string> {
  const map = new Map<string, string>()
  const p = join(kimiHome, 'kimi.json')
  if (!existsSync(p)) return map
  const parsed = readJsonSafe<{ work_dirs?: unknown }>(p)
  if (!parsed?.work_dirs) return map
  const dirs = parsed.work_dirs
  const addPath = (rawPath: string): void => {
    const clean = rawPath.trim()
    if (!clean) return
    map.set(md5Hex(clean), clean)
    map.set(md5Hex(normalizePath(clean)), clean)
    map.set(md5Hex(clean.replace(/\\/g, '/')), clean)
  }
  if (Array.isArray(dirs)) {
    for (const item of dirs) {
      if (typeof item === 'string') addPath(item)
      else if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
        addPath(String((item as { path: string }).path))
      }
    }
  } else if (typeof dirs === 'object') {
    for (const [k, v] of Object.entries(dirs as Record<string, unknown>)) {
      if (typeof v === 'string') {
        map.set(k, v)
        addPath(v)
      } else if (v && typeof v === 'object' && typeof (v as { path?: unknown }).path === 'string') {
        const vp = String((v as { path: string }).path)
        map.set(k, vp)
        addPath(vp)
      }
    }
  }
  return map
}

/**
 * Read friendly workspace names mapped by normalized root path from Kimi Code's
 * `~/.kimi-code/projects.json`, strictly read-only.
 */
export function readKimiCodeProjectNames(kimiCodeHome: string): Record<string, string> {
  const out: Record<string, string> = {}
  const workspaces = readWorkspaceRoots(kimiCodeHome)
  for (const ws of workspaces.values()) {
    const norm = normalizePath(ws.root)
    if (norm && ws.name && !(norm in out)) {
      out[norm] = ws.name
    }
  }
  return out
}

function probeTitleFromWire(wirePath: string): string {
  try {
    const buf = readFilePrefix(wirePath, 131_072)
    for (const line of buf.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (obj.type !== 'context.append_message') continue
      const msg = obj.message as Record<string, unknown> | undefined
      if (!msg || msg.role !== 'user') continue
      const origin = msg.origin as Record<string, unknown> | undefined
      const kind = typeof origin?.kind === 'string' ? origin.kind : ''
      if (kind && kind !== 'user') continue
      const parts = extractUserParts(msg.content, origin)
      const text = parts
        .map((p) => p.text ?? '')
        .filter(Boolean)
        .join(' ')
      if (text) return makeTitle(text)
    }
  } catch {
    /* ignore */
  }
  return ''
}

function probeTitleFromContext(ctxPath: string): string {
  try {
    const buf = readFilePrefix(ctxPath, 131_072)
    for (const line of buf.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const role = String(obj.role ?? '')
      if (role !== 'user') continue
      const parts = extractUserParts(obj.content, undefined)
      const text = parts
        .map((p) => p.text ?? '')
        .filter(Boolean)
        .join(' ')
      if (text) return makeTitle(text)
    }
  } catch {
    /* ignore */
  }
  return ''
}

function extractUserParts(content: unknown, origin?: Record<string, unknown>): NormalizedPart[] {
  const parts: NormalizedPart[] = []
  if (typeof content === 'string') {
    const trimmed = content.trim()
    if (trimmed && !isSyntheticText(trimmed)) {
      const attach = trimmed.match(ATTACHED_FILE_RE)
      parts.push({ type: 'text', text: attach ? `[附件: ${attach[1]}]` : trimmed })
    }
  } else if (Array.isArray(content)) {
    for (const rawItem of content) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const type = String(item.type ?? '')
      if (type === 'text' && typeof item.text === 'string') {
        const trimmed = item.text.trim()
        if (!trimmed) continue
        if (!origin && isSyntheticText(trimmed)) continue
        const attach = trimmed.match(ATTACHED_FILE_RE)
        parts.push({ type: 'text', text: attach ? `[附件: ${attach[1]}]` : trimmed })
      } else if (type === 'image_url' || type === 'imageUrl' || type === 'image') {
        const imgObj =
          (item.imageUrl as Record<string, unknown> | undefined) ??
          (item.image_url as Record<string, unknown> | undefined)
        const name = typeof imgObj?.name === 'string' && imgObj.name.trim() ? imgObj.name.trim() : ''
        parts.push({ type: 'text', text: name ? `[图片: ${name}]` : '[图片]' })
      }
    }
  }

  if (parts.length === 0 && origin) {
    const clientMeta = origin.clientMetadata
    if (Array.isArray(clientMeta)) {
      const first = clientMeta[0] as Record<string, unknown> | undefined
      const display = typeof first?.display_text === 'string' ? first.display_text.trim() : ''
      if (display && !isSyntheticText(display)) {
        parts.push({ type: 'text', text: display })
      }
    }
  }
  return parts
}

function extractTextOnly(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const out: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    if (obj.type === 'text' && typeof obj.text === 'string' && obj.text.trim()) {
      out.push(obj.text.trim())
    }
  }
  return out.join('\n')
}

function resolveSessionDirFromWire(wirePath: string): string {
  // v2: <sessionDir>/agents/main/wire.jsonl
  return dirname(dirname(dirname(wirePath)))
}

export function listKimiCodeSessions(
  kimiCodeHome: string,
  cwd?: string,
  cache?: ScanCache
): SourceSummary[] {
  const sessionsRoot = join(kimiCodeHome, 'sessions')
  if (!isExistingDir(sessionsRoot)) return []

  const workspaces = readWorkspaceRoots(kimiCodeHome)
  const indexMap = readSessionIndex(kimiCodeHome)
  const legacyWorkDirs = readLegacyWorkDirs(kimiCodeHome)
  const wantCwd = cwd ? normalizePath(cwd) : ''
  const out: SourceSummary[] = []
  const seenIds = new Set<string>()

  for (const groupEntry of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!groupEntry.isDirectory()) continue
    if (groupEntry.name.startsWith('.')) continue // skip .index-cache, .index-dirty
    const groupPath = join(sessionsRoot, groupEntry.name)
    const wsMeta = workspaces.get(groupEntry.name)
    const legacyDirCwd = legacyWorkDirs.get(groupEntry.name) ?? ''

    for (const sessEntry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!sessEntry.isDirectory()) continue
      if (sessEntry.name.startsWith('.')) continue
      const sessDir = join(groupPath, sessEntry.name)
      const wirePath = join(sessDir, 'agents', 'main', 'wire.jsonl')
      const legacyCtxPath = join(sessDir, 'context.jsonl')

      const isV2 = existsSync(wirePath)
      const sourcePath = isV2 ? wirePath : existsSync(legacyCtxPath) ? legacyCtxPath : ''
      if (!sourcePath) continue

      let stMtime = 0
      let stSize = 0
      try {
        const st = statSync(sourcePath)
        stMtime = st.mtimeMs
        stSize = st.size
      } catch {
        continue
      }

      const state = readStateJson(sessDir)
      const idxEntry = indexMap.get(state?.id || sessEntry.name)
      const sessionId = String(state?.id || sessEntry.name)
      if (seenIds.has(sessionId)) continue

      let resolvedCwd =
        String(state?.cwd ?? '').trim() ||
        idxEntry?.workDir?.trim() ||
        wsMeta?.root ||
        legacyDirCwd

      const hit = cache?.[sourcePath]
      if (hit && hit.mtimeMs === stMtime && hit.size === stSize) {
        if (!resolvedCwd) resolvedCwd = hit.cwd
      } else if (cache) {
        cache[sourcePath] = {
          ...hit,
          mtimeMs: stMtime,
          size: stSize,
          cwd: resolvedCwd
        }
      }

      if (wantCwd && (!resolvedCwd || normalizePath(resolvedCwd) !== wantCwd)) continue

      const title =
        makeTitle(String(state?.title ?? '').trim()) ||
        (isV2 ? probeTitleFromWire(sourcePath) : probeTitleFromContext(sourcePath)) ||
        makeTitle(String(state?.lastPrompt ?? '').trim())
      const updatedAt = Math.max(stMtime, Number(state?.updatedAt ?? 0) || 0)

      seenIds.add(sessionId)
      out.push({
        externalId: sessionId,
        title,
        sourcePath,
        cwd: resolvedCwd,
        updatedAt
      })
    }
  }

  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

function loadV2WireSession(
  wirePath: string,
  meta?: { externalId?: string; title?: string; cwd?: string }
): NormalizedConversation {
  const sessDir = resolveSessionDirFromWire(wirePath)
  const state = readStateJson(sessDir)
  const raw = readFileSync(wirePath, 'utf8')
  const messages: NormalizedMessage[] = []
  const seenMsgIds = new Set<string>()
  let cwd = meta?.cwd || String(state?.cwd ?? '').trim()
  let startedAt = Number(state?.createdAt ?? 0) || 0
  let updatedAt = Number(state?.updatedAt ?? 0) || 0

  let buf: NormalizedPart[] = []
  let bufTs = 0
  const flushAssistant = (): void => {
    if (buf.length === 0) return
    messages.push({ role: 'assistant', parts: buf, timestamp: bufTs, sequence: messages.length })
    buf = []
    bufTs = 0
  }

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    const type = String(obj.type ?? '')
    const ts = Number(obj.time ?? obj.created_at ?? obj.createdAt ?? 0) || 0
    if (ts > updatedAt) updatedAt = ts
    if (!startedAt && ts > 0 && type === 'metadata') startedAt = ts

    if (type === 'changeNotifier.snapshot' && !cwd) {
      const wsMap = obj.workspacePrimaryByWorkspace as Record<string, unknown> | undefined
      if (wsMap && typeof wsMap === 'object') {
        const firstVal = Object.values(wsMap).find((v) => typeof v === 'string' && v.trim())
        if (typeof firstVal === 'string') cwd = firstVal.trim()
      }
      continue
    }

    if (type === 'context.append_message') {
      const msg = obj.message as Record<string, unknown> | undefined
      if (!msg || msg.role !== 'user') continue

      const origin = msg.origin as Record<string, unknown> | undefined
      const kind = typeof origin?.kind === 'string' ? origin.kind : ''
      if (kind && SKIPPED_ORIGIN_KINDS.has(kind)) continue

      const msgId = typeof msg.id === 'string' ? msg.id : ''
      if (msgId) {
        if (seenMsgIds.has(msgId)) continue
        seenMsgIds.add(msgId)
      }

      const parts = extractUserParts(msg.content, origin)
      if (parts.length === 0) continue

      flushAssistant()
      messages.push({
        externalId: msgId || undefined,
        role: 'user',
        parts,
        timestamp: ts,
        sequence: messages.length
      })
      continue
    }

    if (type === 'context.append_loop_event') {
      const ev = obj.event as Record<string, unknown> | undefined
      if (!ev) continue
      const evType = String(ev.type ?? '')

      if (evType === 'content.part') {
        const part = ev.part as Record<string, unknown> | undefined
        if (!part || part.type !== 'text') continue // skip 'think' and other internal parts
        const text = typeof part.text === 'string' ? part.text.trim() : ''
        if (!text) continue
        if (buf.some((p) => p.type === 'text')) flushAssistant()
        bufTs = bufTs || ts || Number(ev.startedAt ?? 0) || 0
        buf.push({ type: 'text', text })
        continue
      }

      if (evType === 'tool.call') {
        const name = String(ev.name ?? 'tool')
        const rawArgs =
          typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args ?? {})
        bufTs = bufTs || ts
        buf.push({
          type: 'tool-call',
          toolName: name,
          text: `[tool ${name}] ${oneLine(rawArgs).slice(0, 200)}`
        })
        continue
      }

      if (evType === 'tool.result') {
        const result = ev.result as Record<string, unknown> | string | undefined
        let outText = ''
        if (typeof result === 'string') outText = result
        else if (result && typeof result === 'object') {
          outText =
            typeof result.output === 'string'
              ? result.output
              : typeof result.error === 'string'
                ? result.error
                : extractTextOnly(result.content)
        }
        const clean = oneLine(outText)
        if (!clean) continue
        bufTs = bufTs || ts
        buf.push({
          type: 'tool-result',
          text: `→ ${clean.slice(0, 400)}`
        })
      }
    }
  }
  flushAssistant()

  let mtime = 0
  try {
    mtime = statSync(wirePath).mtimeMs
  } catch {
    /* ignore */
  }
  const fallbackId = sessDir.split(/[\\/]/).pop() || wirePath
  const firstUser =
    messages.find((m) => m.role === 'user')?.parts?.find((p) => p.type === 'text')?.text ?? ''

  return {
    externalId: meta?.externalId || String(state?.id || fallbackId),
    title: makeTitle(meta?.title || String(state?.title ?? '').trim() || firstUser),
    sourcePath: wirePath,
    cwd: cwd || undefined,
    startedAt,
    updatedAt: updatedAt || mtime,
    messages
  }
}

function loadLegacyContextSession(
  ctxPath: string,
  meta?: { externalId?: string; title?: string; cwd?: string }
): NormalizedConversation {
  const sessDir = dirname(ctxPath)
  const state = readStateJson(sessDir)
  const raw = readFileSync(ctxPath, 'utf8')
  const messages: NormalizedMessage[] = []
  let cwd = meta?.cwd || String(state?.cwd ?? '').trim()
  let startedAt = Number(state?.createdAt ?? 0) || 0
  let updatedAt = Number(state?.updatedAt ?? 0) || 0

  let buf: NormalizedPart[] = []
  let bufTs = 0
  const flushAssistant = (): void => {
    if (buf.length === 0) return
    messages.push({ role: 'assistant', parts: buf, timestamp: bufTs, sequence: messages.length })
    buf = []
    bufTs = 0
  }

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    const role = String(obj.role ?? '')
    if (!role || role.startsWith('_') || role === 'system') continue
    const ts = Number(obj.time ?? obj.timestamp ?? obj.created_at ?? 0) || 0
    if (ts > updatedAt) updatedAt = ts
    if (!startedAt && ts > 0) startedAt = ts

    if (role === 'user') {
      const parts = extractUserParts(obj.content, undefined)
      if (parts.length === 0) continue
      flushAssistant()
      messages.push({
        role: 'user',
        parts,
        timestamp: ts,
        sequence: messages.length
      })
      continue
    }

    if (role === 'assistant') {
      const content = obj.content
      const texts: string[] = []
      if (typeof content === 'string') {
        if (content.trim()) texts.push(content.trim())
      } else if (Array.isArray(content)) {
        for (const item of content) {
          if (!item || typeof item !== 'object') continue
          const block = item as Record<string, unknown>
          const bType = String(block.type ?? '')
          if (bType === 'think' || bType === 'thinking') continue
          if (bType === 'text' && typeof block.text === 'string' && block.text.trim()) {
            texts.push(block.text.trim())
          }
        }
      }
      if (texts.length > 0) {
        if (buf.some((p) => p.type === 'text')) flushAssistant()
        bufTs = bufTs || ts
        buf.push({ type: 'text', text: texts.join('\n') })
      }
      const toolCalls = obj.tool_calls
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          if (!tc || typeof tc !== 'object') continue
          const fn = (tc as { function?: { name?: unknown; arguments?: unknown } }).function
          const name = String(fn?.name ?? (tc as { name?: unknown }).name ?? 'tool')
          const args =
            typeof fn?.arguments === 'string'
              ? fn.arguments
              : JSON.stringify(fn?.arguments ?? {})
          bufTs = bufTs || ts
          buf.push({
            type: 'tool-call',
            toolName: name,
            text: `[tool ${name}] ${oneLine(args).slice(0, 200)}`
          })
        }
      }
      continue
    }

    if (role === 'tool') {
      const resText = oneLine(extractTextOnly(obj.content))
      if (!resText) continue
      bufTs = bufTs || ts
      buf.push({ type: 'tool-result', text: `→ ${resText.slice(0, 400)}` })
    }
  }
  flushAssistant()

  let mtime = 0
  try {
    mtime = statSync(ctxPath).mtimeMs
  } catch {
    /* ignore */
  }
  const fallbackId = sessDir.split(/[\\/]/).pop() || ctxPath
  const firstUser =
    messages.find((m) => m.role === 'user')?.parts?.find((p) => p.type === 'text')?.text ?? ''

  return {
    externalId: meta?.externalId || String(state?.id || fallbackId),
    title: makeTitle(meta?.title || String(state?.title ?? '').trim() || firstUser),
    sourcePath: ctxPath,
    cwd: cwd || undefined,
    startedAt,
    updatedAt: updatedAt || mtime,
    messages
  }
}

export function loadKimiCodeSession(
  sourcePath: string,
  meta?: { externalId?: string; title?: string; cwd?: string }
): NormalizedConversation {
  if (sourcePath.endsWith('wire.jsonl')) {
    return loadV2WireSession(sourcePath, meta)
  }
  return loadLegacyContextSession(sourcePath, meta)
}
