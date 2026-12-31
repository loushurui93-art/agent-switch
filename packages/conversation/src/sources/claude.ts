/**
 * Claude Code conversation source — reads `~/.claude/projects/<encoded>/
 * <uuid>.jsonl` strictly read-only. Line shapes verified on-machine:
 * {type:"user"|"assistant", message:{role, content: string|blocks}, cwd,
 *  timestamp, isSidechain?}; assistant blocks: thinking/text/tool_use;
 * user blocks: string | text/tool_result; ai-title lines carry titles.
 * Subagent sidechains (isSidechain:true) are skipped as internal noise.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  NormalizedConversation,
  NormalizedMessage,
  NormalizedPart,
  SourceSummary
} from '../model'
import { makeTitle, readFilePrefix } from './codex'
import type { ScanCache } from './codex'

const CLAUDE_WRAPPER_TAGS = [
  'system-reminder',
  'local-command-caveat',
  'local-command-stdout',
  'local-command-stderr',
  'command-name',
  'command-message',
  'command-args',
  'ide_opened_file',
  'ide_selection',
  'user-prompt-submit-hook'
]

/** Strip noisy internal Claude Code XML/system wrappers while preserving real prompt/reply text. */
export function cleanClaudeText(raw: string): string {
  let t = raw
  for (const tag of CLAUDE_WRAPPER_TAGS) {
    t = t.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'), '')
  }
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}

interface ClaudeLine {
  type?: string
  sessionId?: string
  cwd?: string
  timestamp?: string
  isSidechain?: boolean
  title?: string
  message?: {
    role?: string
    content?: string | Array<{ type?: string; text?: string; name?: string; input?: unknown }>
  }
}

export function listClaudeSessions(claudeHome: string, cwd?: string, cache?: ScanCache): SourceSummary[] {
  const projectsDir = join(claudeHome, 'projects')
  if (!existsSync(projectsDir)) return []
  const out: SourceSummary[] = []
  for (const dir of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const dirPath = join(projectsDir, dir.name)
    for (const f of readdirSync(dirPath, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue
      const abs = join(dirPath, f.name)
      const id = f.name.replace(/\.jsonl$/, '')
      let meta: { cwd: string; updated: number; title: string }
      if (cache) {
        try {
          const st = statSync(abs)
          const hit = cache[abs]
          if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            meta = { cwd: hit.cwd, updated: st.mtimeMs, title: '' }
            push()
            continue
          }
        } catch {
          /* fall through */
        }
      }
      try {
        meta = readHeader(abs)
      } catch {
        continue
      }
      if (cache) {
        try {
          const st = statSync(abs)
          const prev = cache[abs]
          cache[abs] = { ...prev, mtimeMs: st.mtimeMs, size: st.size, cwd: meta.cwd }
        } catch {
          /* ignore */
        }
      }
      push()

      function push(): void {
        if (cwd && norm(meta.cwd) !== norm(cwd)) return
        out.push({
          externalId: id,
          title: meta.title,
          sourcePath: abs,
          cwd: meta.cwd,
          updatedAt: meta.updated
        })
      }
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

export function loadClaudeSession(abs: string): NormalizedConversation {
  const text = readFileSync(abs, 'utf8')
  const messages: NormalizedMessage[] = []
  let startedAt = 0
  let updatedAt = 0
  let cwd = ''
  let title = ''

  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let env: ClaudeLine
    try {
      env = JSON.parse(line) as ClaudeLine
    } catch {
      continue
    }
    if (env.type === 'ai-title' && env.title) {
      title = env.title
      continue
    }
    if (!cwd && env.cwd) cwd = env.cwd
    if (env.type !== 'user' && env.type !== 'assistant') continue
    if (env.isSidechain) continue
    const msg = env.message
    if (!msg) continue
    const ts = env.timestamp ? Date.parse(env.timestamp) || 0 : 0
    if (!startedAt && ts) startedAt = ts
    if (ts > updatedAt) updatedAt = ts
    const baseRole = env.type === 'user' ? 'user' : 'assistant'

    if (typeof msg.content === 'string') {
      const t = baseRole === 'user' ? cleanClaudeText(msg.content) : msg.content.trim()
      if (!t) continue
      messages.push({
        role: baseRole,
        parts: [{ type: 'text', text: t }],
        timestamp: ts,
        sequence: messages.length
      })
      continue
    }
    const nonToolParts: NormalizedPart[] = []
    const toolResultParts: NormalizedPart[] = []
    for (const b of msg.content ?? []) {
      const bt = b.type ?? ''
      if (bt === 'text' && typeof b.text === 'string') {
        const cleaned = baseRole === 'user' ? cleanClaudeText(b.text) : b.text.trim()
        if (cleaned) nonToolParts.push({ type: 'text', text: cleaned })
      } else if (bt === 'tool_use') {
        nonToolParts.push({
          type: 'tool-call',
          toolName: b.name ?? 'tool',
          text: `[tool ${b.name ?? ''}] ${JSON.stringify(b.input ?? {}).slice(0, 200)}`
        })
      } else if (bt === 'tool_result') {
        // tool_result content may be string or blocks; keep a short tail
        const inner = b as unknown as { content?: unknown }
        let t = ''
        if (typeof inner.content === 'string') t = inner.content
        else if (Array.isArray(inner.content)) {
          t = (inner.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n')
        }
        if (t) toolResultParts.push({ type: 'tool-result', text: `→ ${t.slice(0, 400)}` })
      }
      // thinking blocks intentionally dropped (internal reasoning noise)
    }

    if (baseRole === 'user') {
      if (toolResultParts.length > 0) {
        messages.push({
          role: 'tool',
          parts: toolResultParts,
          timestamp: ts,
          sequence: messages.length
        })
      }
      if (nonToolParts.length > 0) {
        messages.push({
          role: 'user',
          parts: nonToolParts,
          timestamp: ts,
          sequence: messages.length
        })
      }
    } else {
      const combined = [...nonToolParts, ...toolResultParts]
      if (combined.length > 0) {
        messages.push({
          role: 'assistant',
          parts: combined,
          timestamp: ts,
          sequence: messages.length
        })
      }
    }
  }

  let mtime = 0
  try {
    mtime = statSync(abs).mtimeMs
  } catch {
    /* ignore */
  }
  const fallback =
    messages.find((m) => m.role === 'user')?.parts?.find((p) => p.type === 'text')?.text ?? ''
  return {
    externalId: abs.split(/[\\/]/).pop()?.replace(/\.jsonl$/, '') ?? abs,
    title: title || makeTitle(fallback),
    sourcePath: abs,
    cwd: cwd || undefined,
    startedAt,
    updatedAt: updatedAt || mtime,
    messages
  }
}

function readHeader(abs: string): { cwd: string; updated: number; title: string } {
  // scan a bounded prefix — cwd/timestamp/title appear early without reading huge files into RAM
  const text = readFilePrefix(abs, 262_144).toString('utf8')
  let cwd = ''
  let title = ''
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const env = JSON.parse(line) as ClaudeLine
      if (!cwd && env.cwd) cwd = env.cwd
      if (!title && env.type === 'ai-title' && env.title) title = env.title
      if (cwd) break
    } catch {
      continue
    }
  }
  let updated = 0
  try {
    updated = statSync(abs).mtimeMs
  } catch {
    /* ignore */
  }
  return { cwd, updated, title }
}

function norm(p: string): string {
  return p
    .replace(/^\\\\\?\\/i, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}
