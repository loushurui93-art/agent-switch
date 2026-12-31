/**
 * Codex adapter (Stage 1 Global MCP Hub).
 *
 * Verified facts (cli 0.159.x on this machine, `codex mcp list` checked):
 * - Respects `$CODEX_HOME` (falls back to `~/.codex`).
 * - Writes a SINGLE global `[mcp_servers.agent-switch]` section in
 *   `config.toml` with `command`, `args`, `env`, and auto-cleans legacy
 *   `[mcp_servers.cross-agent-sync]` / `*-<pid8>` sections (including quoted
 *   key forms and `.env` sub-tables).
 * - Surgically replaces only our own sections/sub-tables and preserves all
 *   other TOML sections and comments byte-for-byte.
 * - Reads `AGENTS.md` at the project root.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  GLOBAL_SERVER_NAME,
  agentsMdContent,
  applyWrite,
  buildRulesFile,
  compareMcpEntry,
  isLegacyServerKey,
  legacyServerNameFor,
  planWrite,
  serverNameFor,
  stripBom,
  type AgentAdapter,
  type ExpectedMcpConfig,
  type GeneratedFile,
  type InspectedMcpEntry,
  type McpConfigStatus,
  type McpServerConfig,
  type WritePlan
} from '@agent-switch/adapter-common'

export { serverNameFor }

const GLOBAL_SECTION = `mcp_servers.${GLOBAL_SERVER_NAME}`
const GLOBAL_PARTS = ['mcp_servers', GLOBAL_SERVER_NAME]

export interface CodexPaths {
  /** Codex home, defaults to $CODEX_HOME or ~/.codex (tests inject a temp dir). */
  home?: string
}

function tomlString(s: string): string {
  return JSON.stringify(s) // JSON string escaping is valid TOML basic-string escaping
}

/**
 * Parse a TOML dotted key path (supports bare keys, double-quoted basic strings,
 * and single-quoted literal strings).
 */
function parseDottedKey(input: string): string[] | null {
  const parts: string[] = []
  let i = 0
  const n = input.length

  const skipWs = (): void => {
    while (i < n && (input[i] === ' ' || input[i] === '\t')) i++
  }

  while (true) {
    skipWs()
    if (i >= n) return null
    const ch = input[i]
    if (ch === '"') {
      i++
      let raw = '"'
      let closed = false
      while (i < n) {
        const c = input[i++]
        raw += c
        if (c === '\\' && i < n) {
          raw += input[i++]
          continue
        }
        if (c === '"') {
          closed = true
          break
        }
      }
      if (!closed) return null
      try {
        parts.push(JSON.parse(raw) as string)
      } catch {
        return null
      }
    } else if (ch === "'") {
      i++
      let value = ''
      let closed = false
      while (i < n) {
        const c = input[i++]
        if (c === "'") {
          closed = true
          break
        }
        value += c
      }
      if (!closed) return null
      parts.push(value)
    } else {
      const start = i
      while (i < n && /[A-Za-z0-9_-]/.test(input[i])) i++
      if (i === start) return null
      parts.push(input.slice(start, i))
    }
    skipWs()
    if (i >= n) break
    if (input[i] !== '.') return null
    i++
  }

  return parts.length > 0 ? parts : null
}

/**
 * Parse a TOML `[table.header]` line into unquoted key segments.
 * Returns null for non-header lines, array-of-tables `[[...]]`, or invalid headers.
 */
export function parseTomlTableHeader(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('[') || trimmed.startsWith('[[')) return null

  // Find closing `]` outside quotes
  let inDouble = false
  let inSingle = false
  let closeIdx = -1
  for (let i = 1; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (inDouble) {
      if (c === '\\') {
        i++
        continue
      }
      if (c === '"') inDouble = false
    } else if (inSingle) {
      if (c === "'") inSingle = false
    } else {
      if (c === '"') inDouble = true
      else if (c === "'") inSingle = true
      else if (c === ']') {
        closeIdx = i
        break
      } else if (c === '#') {
        return null
      }
    }
  }
  if (closeIdx === -1) return null
  const after = trimmed.slice(closeIdx + 1).trim()
  if (after !== '' && !after.startsWith('#')) return null

  return parseDottedKey(trimmed.slice(1, closeIdx))
}

function isAnyTableHeader(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('[')) return false
  if (trimmed.startsWith('[[')) {
    return /\]\]\s*(?:#.*)?$/.test(trimmed)
  }
  return parseTomlTableHeader(line) !== null
}

function keysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((part, idx) => part === b[idx])
}

function isSubtableOf(parts: string[], parent: string[]): boolean {
  return parts.length > parent.length && parent.every((part, idx) => parts[idx] === part)
}

function stripTomlComment(raw: string): string {
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (inDouble) {
      if (c === '\\') {
        i++
        continue
      }
      if (c === '"') inDouble = false
    } else if (inSingle) {
      if (c === "'") inSingle = false
    } else {
      if (c === '"') inDouble = true
      else if (c === "'") inSingle = true
      else if (c === '#') return raw.slice(0, i)
    }
  }
  return raw
}

function parseTomlStringValue(raw: string): { value: string; rest: string } | null {
  const s = raw.trimStart()
  if (s.startsWith('"')) {
    let i = 1
    let tok = '"'
    while (i < s.length) {
      const c = s[i++]
      tok += c
      if (c === '\\' && i < s.length) {
        tok += s[i++]
        continue
      }
      if (c === '"') {
        try {
          return { value: JSON.parse(tok) as string, rest: s.slice(i) }
        } catch {
          return null
        }
      }
    }
    return null
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1)
    if (end === -1) return null
    return { value: s.slice(1, end), rest: s.slice(end + 1) }
  }
  return null
}

function parseTomlStringArray(raw: string): string[] | null {
  let s = raw.trim()
  if (!s.startsWith('[') || !s.endsWith(']')) return null
  s = s.slice(1, -1).trim()
  if (s === '') return []
  const items: string[] = []
  while (s.length > 0) {
    const parsed = parseTomlStringValue(s)
    if (!parsed) return null
    items.push(parsed.value)
    s = parsed.rest.trim()
    if (s === '') break
    if (!s.startsWith(',')) return null
    s = s.slice(1).trim()
  }
  return items
}

function parseTomlInlineTable(raw: string): Record<string, string> | null {
  let s = raw.trim()
  if (!s.startsWith('{') || !s.endsWith('}')) return null
  s = s.slice(1, -1).trim()
  const out: Record<string, string> = {}
  if (s === '') return out
  while (s.length > 0) {
    const eqIdx = findTopLevelEquals(s)
    if (eqIdx === -1) return null
    const keyParts = parseDottedKey(s.slice(0, eqIdx).trim())
    if (!keyParts || keyParts.length !== 1) return null
    const valParsed = parseTomlStringValue(s.slice(eqIdx + 1))
    if (!valParsed) return null
    out[keyParts[0]] = valParsed.value
    s = valParsed.rest.trim()
    if (s === '') break
    if (!s.startsWith(',')) return null
    s = s.slice(1).trim()
  }
  return out
}

function findTopLevelEquals(line: string): number {
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (inDouble) {
      if (c === '\\') {
        i++
        continue
      }
      if (c === '"') inDouble = false
    } else if (inSingle) {
      if (c === "'") inSingle = false
    } else {
      if (c === '"') inDouble = true
      else if (c === "'") inSingle = true
      else if (c === '=') return i
    }
  }
  return -1
}

function parseSectionKeyValues(lines: string[]): {
  values: Record<string, string>
  error?: string
} {
  const values: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const stripped = stripTomlComment(lines[i]).trim()
    if (stripped === '') continue
    const eqIdx = findTopLevelEquals(stripped)
    if (eqIdx === -1) {
      return { values, error: `Invalid TOML line: ${lines[i].trim()}` }
    }
    const keyParts = parseDottedKey(stripped.slice(0, eqIdx).trim())
    if (!keyParts || keyParts.length === 0) {
      return { values, error: `Invalid TOML key: ${stripped.slice(0, eqIdx).trim()}` }
    }
    let val = stripped.slice(eqIdx + 1).trim()
    // Collect multiline arrays / inline tables
    if (val.startsWith('[') && !val.endsWith(']')) {
      while (i + 1 < lines.length && !val.trimEnd().endsWith(']')) {
        i++
        val += ` ${stripTomlComment(lines[i]).trim()}`
      }
    } else if (val.startsWith('{') && !val.endsWith('}')) {
      while (i + 1 < lines.length && !val.trimEnd().endsWith('}')) {
        i++
        val += ` ${stripTomlComment(lines[i]).trim()}`
      }
    }
    values[keyParts.join('.')] = val.trim()
  }
  return { values }
}

function serverSection(cfg: McpServerConfig): string {
  const envEntries = [
    ...Object.entries(cfg.extraEnv ?? {}).map(([k, v]) => `${k} = ${tomlString(v)}`),
    `AGENT_SWITCH_DB_PATH = ${tomlString(cfg.dbPath)}`,
    `AGENT_SWITCH_AGENT_ID = ${tomlString(cfg.agentId)}`
  ]
  if (cfg.projectId) {
    envEntries.push(`AGENT_SWITCH_PROJECT_ID = ${tomlString(cfg.projectId)}`)
  }
  return [
    `[${GLOBAL_SECTION}]`,
    '# managed by agent-switch',
    `command = ${tomlString(cfg.nodePath ?? process.execPath)}`,
    `args = [${tomlString(cfg.serverEntry)}]`,
    `env = { ${envEntries.join(', ')} }`
  ].join('\n')
}

interface TomlBlock {
  header: string[] | null
  startLine: number
  endLine: number // exclusive
}

function splitTomlBlocks(lines: string[]): TomlBlock[] {
  const blocks: TomlBlock[] = []
  let start = 0
  let currentHeader: string[] | null = null

  for (let i = 0; i < lines.length; i++) {
    if (isAnyTableHeader(lines[i])) {
      if (i > start || currentHeader !== null) {
        blocks.push({ header: currentHeader, startLine: start, endLine: i })
      }
      currentHeader = parseTomlTableHeader(lines[i])
      start = i
    }
  }
  if (start < lines.length || currentHeader !== null) {
    blocks.push({ header: currentHeader, startLine: start, endLine: lines.length })
  }
  return blocks
}

function parseTargetParts(section: string): string[] {
  return parseDottedKey(section) ?? section.split('.')
}

function inspectTomlServer(toml: string): InspectedMcpEntry {
  const lines = stripBom(toml).split(/\r?\n/)
  const blocks = splitTomlBlocks(lines)
  const mainBlocks = blocks.filter((b) => b.header && keysEqual(b.header, GLOBAL_PARTS))
  const envBlocks = blocks.filter(
    (b) => b.header && keysEqual(b.header, [...GLOBAL_PARTS, 'env'])
  )

  if (mainBlocks.length === 0 && envBlocks.length === 0) {
    return { exists: false, valid: false }
  }
  if (mainBlocks.length > 1) {
    return {
      exists: true,
      valid: false,
      error: `Duplicate [${GLOBAL_SECTION}] tables found in Codex config.toml`
    }
  }
  if (envBlocks.length > 1) {
    return {
      exists: true,
      valid: false,
      error: `Duplicate [${GLOBAL_SECTION}.env] tables found in Codex config.toml`
    }
  }

  let command: string | undefined
  let args: string[] | undefined
  let url: string | undefined
  let env: Record<string, string> | undefined
  let hasInlineEnv = false

  if (mainBlocks.length === 1) {
    const bodyLines = lines.slice(mainBlocks[0].startLine + 1, mainBlocks[0].endLine)
    const parsed = parseSectionKeyValues(bodyLines)
    if (parsed.error) {
      return { exists: true, valid: false, error: parsed.error }
    }
    const vals = parsed.values

    if (vals.command !== undefined) {
      const s = parseTomlStringValue(vals.command)
      if (!s || s.rest.trim() !== '') {
        return { exists: true, valid: false, error: 'Invalid command value in TOML' }
      }
      command = s.value
    }

    if (vals.url !== undefined) {
      const s = parseTomlStringValue(vals.url)
      if (!s || s.rest.trim() !== '') {
        return { exists: true, valid: false, error: 'Invalid url value in TOML' }
      }
      url = s.value
    }

    if (vals.args !== undefined) {
      const arr = parseTomlStringArray(vals.args)
      if (!arr) {
        return { exists: true, valid: false, error: 'Invalid args array in TOML' }
      }
      args = arr
    }

    if (vals.env !== undefined) {
      hasInlineEnv = true
      const tbl = parseTomlInlineTable(vals.env)
      if (!tbl) {
        return { exists: true, valid: false, error: 'Invalid inline env table in TOML' }
      }
      env = { ...tbl }
    }

    // Handle dotted `env.FOO = "bar"` keys inside main section
    for (const [k, v] of Object.entries(vals)) {
      if (k.startsWith('env.')) {
        const s = parseTomlStringValue(v)
        if (!s || s.rest.trim() !== '') {
          return { exists: true, valid: false, error: `Invalid ${k} value in TOML` }
        }
        env = env ?? {}
        env[k.slice(4)] = s.value
      }
    }
  }

  if (envBlocks.length === 1) {
    if (hasInlineEnv) {
      return {
        exists: true,
        command,
        args,
        url,
        env,
        valid: false,
        error: `Conflicting inline env and [${GLOBAL_SECTION}.env] sub-table`
      }
    }
    const envLines = lines.slice(envBlocks[0].startLine + 1, envBlocks[0].endLine)
    const parsedEnv = parseSectionKeyValues(envLines)
    if (parsedEnv.error) {
      return { exists: true, command, args, url, valid: false, error: parsedEnv.error }
    }
    env = env ?? {}
    for (const [k, v] of Object.entries(parsedEnv.values)) {
      const s = parseTomlStringValue(v)
      if (!s || s.rest.trim() !== '') {
        return { exists: true, command, args, url, valid: false, error: `Invalid env.${k} value` }
      }
      env[k] = s.value
    }
  }

  if (!command && !url) {
    return {
      exists: true,
      args,
      env,
      valid: false,
      error: `[${GLOBAL_SECTION}] is missing command or url`
    }
  }

  return { exists: true, command, args, env, url, valid: true }
}

/**
 * Replace our section (matching both bare and quoted TOML keys) and remove any
 * duplicate target or `.env` sub-table so we never emit duplicate `env` keys.
 * All unrelated sections and comments are preserved byte-for-byte.
 */
export function replaceOrAppendSection(toml: string, section: string, body: string): string {
  const cleanToml = stripBom(toml)
  const targetParts = parseTargetParts(section)
  const envParts = [...targetParts, 'env']
  const lines = cleanToml === '' ? [] : cleanToml.split('\n')
  const blocks = splitTomlBlocks(lines)

  const matchIndices = blocks
    .map((b, idx) =>
      b.header && (keysEqual(b.header, targetParts) || keysEqual(b.header, envParts)) ? idx : -1
    )
    .filter((idx) => idx !== -1)

  if (matchIndices.length === 0) {
    const prefix = cleanToml.endsWith('\n') || cleanToml === '' ? '' : '\n'
    return `${cleanToml}${prefix}${body}\n`
  }

  const firstIdx = matchIndices[0]
  const out: string[] = []
  let replaced = false
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const isTargetOrEnv =
      b.header !== null && (keysEqual(b.header, targetParts) || keysEqual(b.header, envParts))
    if (isTargetOrEnv) {
      if (!replaced && i === firstIdx) {
        out.push(...body.split('\n'))
        // Keep blank separator line if another block follows
        if (i < blocks.length - 1) out.push('')
        replaced = true
      }
      continue
    }
    out.push(...lines.slice(b.startLine, b.endLine))
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out.length === 0 ? '' : `${out.join('\n')}\n`
}

/** Remove a section (bare or quoted) and all of its sub-tables (e.g. `.env`). */
export function removeSection(toml: string, section: string): string {
  const targetParts = parseTargetParts(section)
  const lines = toml.split('\n')
  const blocks = splitTomlBlocks(lines)

  let matched = false
  const out: string[] = []
  for (const b of blocks) {
    if (b.header && (keysEqual(b.header, targetParts) || isSubtableOf(b.header, targetParts))) {
      matched = true
      continue
    }
    out.push(...lines.slice(b.startLine, b.endLine))
  }
  if (!matched) return toml
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out.length === 0 ? '' : `${out.join('\n')}\n`
}

export function hasSection(toml: string, section: string): boolean {
  const targetParts = parseTargetParts(section)
  const lines = stripBom(toml).split(/\r?\n/)
  return lines.some((l) => {
    const parts = parseTomlTableHeader(l)
    return parts !== null && keysEqual(parts, targetParts)
  })
}

function listLegacySections(toml: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const line of stripBom(toml).split(/\r?\n/)) {
    const parts = parseTomlTableHeader(line)
    if (!parts || parts.length < 2 || parts[0] !== 'mcp_servers') continue
    if (isLegacyServerKey(parts[1])) {
      const key = `mcp_servers.${parts[1]}`
      if (!seen.has(key)) {
        seen.add(key)
        found.push(key)
      }
    }
  }
  return found
}

export function createCodexAdapter(paths: CodexPaths = {}): AgentAdapter {
  const resolveHome = (): string => {
    if (paths.home) return paths.home
    const envHome = process.env.CODEX_HOME?.trim()
    return envHome ? envHome : join(homedir(), '.codex')
  }
  const configPath = (): string => join(resolveHome(), 'config.toml')

  function inspectMcpConfig(): InspectedMcpEntry {
    const p = configPath()
    if (!existsSync(p)) return { exists: false, valid: false }
    return inspectTomlServer(readFileSync(p, 'utf8'))
  }

  return {
    id: 'codex',
    displayName: 'Codex',

    detectInstallation(): boolean {
      return existsSync(resolveHome())
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'AGENTS.md'),
        agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Shared agent rules (Codex reads AGENTS.md natively)'
      )
    },

    inspectMcpConfig,

    mcpConfigStatus(
      _projectRoot?: string,
      _projectId?: string,
      expected?: ExpectedMcpConfig
    ): McpConfigStatus {
      const p = configPath()
      const toml = existsSync(p) ? readFileSync(p, 'utf8') : ''
      const inspected = inspectTomlServer(toml)
      const env = inspected.env
      const isLegacyProjectScoped =
        inspected.exists && Boolean(env?.AGENT_SWITCH_PROJECT_ID || env?.CAS_PROJECT_ID)
      const isGlobal = inspected.exists && inspected.valid && !isLegacyProjectScoped
      const mismatches = isGlobal ? compareMcpEntry(inspected, expected) : []

      const legacy = listLegacySections(toml)
      const hints: string[] = []
      let needsRepair = false

      if (inspected.exists && !inspected.valid) {
        needsRepair = true
        hints.push(inspected.error ?? 'TOML 配置条目无效，建议重新配置修复')
      } else if (isLegacyProjectScoped) {
        needsRepair = true
        hints.push('检测到旧版单项目绑定条目，重新配置将升级为全局模式')
      } else if (mismatches.length > 0) {
        needsRepair = true
        hints.push(`MCP 配置路径或参数不匹配（${mismatches.join(', ')}），建议重新配置修复`)
      }

      if (legacy.length > 0) {
        hints.push(`检测到 ${legacy.length} 条旧版配置，重新配置将自动合并清理`)
      }

      return {
        configured: isGlobal,
        path: p,
        shadowed: false,
        needsRepair: needsRepair || undefined,
        detail: hints.join('；') || undefined
      }
    },

    planMcpConfig(_projectRoot: string, cfg: McpServerConfig): WritePlan {
      const p = configPath()
      const current = existsSync(p) ? readFileSync(p, 'utf8') : null
      let working = current ?? ''
      for (const sec of listLegacySections(working)) {
        working = removeSection(working, sec)
      }
      const next = replaceOrAppendSection(working, GLOBAL_SECTION, serverSection(cfg))
      return planWrite({
        path: p,
        content: next,
        description: 'Codex global MCP config (~/.codex/config.toml)'
      })
    },

    removeMcpConfig(_projectRoot?: string, projectId?: string): void {
      const p = configPath()
      if (!existsSync(p)) return
      const toml = readFileSync(p, 'utf8')
      let next = toml
      if (projectId) {
        // Only remove legacy per-project sections; keep global section intact.
        next = removeSection(next, `mcp_servers.${serverNameFor(projectId)}`)
        next = removeSection(next, `mcp_servers.${legacyServerNameFor(projectId)}`)
      } else {
        next = removeSection(next, GLOBAL_SECTION)
        for (const sec of listLegacySections(next)) {
          next = removeSection(next, sec)
        }
      }
      if (next === toml) return
      applyWrite(
        planWrite({ path: p, content: next, description: 'remove agent-switch section' })
      )
    }
  }
}
