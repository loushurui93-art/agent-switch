/**
 * DeepSeek Harness (`dsh`) adapter (Global MCP Hub).
 *
 * Verified facts (`@deepseek-ai/dsh-mcp-client` & `@deepseek-ai/dsh-app-boot`
 * on this machine):
 * - Global home-level patch layer lives in `~/.dsh/cordis.patch.yml` (or
 *   `$DSH_HOME/cordis.patch.yml`), loaded across desktop, web, headless, and
 *   acp profiles.
 * - Uses `- insert:` entries mounting `@deepseek-ai/dsh-mcp-client` with
 *   `transport: stdio`, `serverName: agent-switch`, `command`, `args`, `env`.
 * - DSH `parsePatchList` allows `!!js` YAML tags and REJECTS an empty or
 *   comments-only `cordis.patch.yml` (must be `[]` when no patches exist).
 *   Therefore we perform surgical comment-fenced text edits preserving `!!js`
 *   expressions, `---` document separators, and trailing comments byte-for-byte,
 *   and emit `[]` when removing the final entry.
 * - Workspace rules: `@deepseek-ai/dsh-agent-instructions` loads `AGENTS.md`
 *   natively.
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
  planWrite,
  stripBom,
  type AgentAdapter,
  type ExpectedMcpConfig,
  type GeneratedFile,
  type InspectedMcpEntry,
  type McpConfigStatus,
  type McpServerConfig,
  type WritePlan
} from '@agent-switch/adapter-common'

export interface DeepSeekHarnessPaths {
  /** DSH home, defaults to $DSH_HOME or ~/.dsh (tests inject a temp dir). */
  home?: string
}

const START_MARKER = '# agent-switch:start'
const END_MARKER = '# agent-switch:end'
const LEGACY_START_MARKER = '# cross-agent-sync:start'
const LEGACY_END_MARKER = '# cross-agent-sync:end'

const EMPTY_ARRAY_LINE_RE = /^\[\](?:\s+(#.*))?$/
const DOC_SEP_RE = /^(?:---|\.\.\.)(?:\s+#.*)?$/
const SERVER_NAME_RE = /^\s*serverName:\s*(?:"agent-switch"|'agent-switch'|agent-switch)\s*(?:#.*)?$/

function yamlQuoted(s: string): string {
  return JSON.stringify(s)
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim()
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s) as string
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

function stripYamlComment(line: string): string {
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
      else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i)
      }
    }
  }
  return line
}

function renderPatchBlock(cfg: McpServerConfig): string {
  const envEntries = [
    ...Object.entries(cfg.extraEnv ?? {}).map(([k, v]) => `          ${k}: ${yamlQuoted(v)}`),
    `          AGENT_SWITCH_DB_PATH: ${yamlQuoted(cfg.dbPath)}`,
    `          AGENT_SWITCH_AGENT_ID: ${yamlQuoted(cfg.agentId)}`
  ]
  if (cfg.projectId) {
    envEntries.push(`          AGENT_SWITCH_PROJECT_ID: ${yamlQuoted(cfg.projectId)}`)
  }
  return [
    START_MARKER,
    '- insert:',
    `    - id: ${yamlQuoted(`mcp-${GLOBAL_SERVER_NAME}`)}`,
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        transport: "stdio"',
    `        serverName: ${yamlQuoted(GLOBAL_SERVER_NAME)}`,
    `        command: ${yamlQuoted(cfg.nodePath ?? process.execPath)}`,
    '        args:',
    `          - ${yamlQuoted(cfg.serverEntry)}`,
    '        env:',
    ...envEntries,
    END_MARKER
  ].join('\n')
}

function extractMarkedBlock(yml: string, startMarker: string, endMarker: string): string | null {
  const lines = stripBom(yml).replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => l.trim() === startMarker)
  if (start === -1) return null
  const end = lines.findIndex((l, i) => i > start && l.trim() === endMarker)
  if (end === -1) return null
  return lines.slice(start, end + 1).join('\n')
}

function isIgnorableYamlLine(trimmed: string): boolean {
  return trimmed === '' || trimmed.startsWith('#') || DOC_SEP_RE.test(trimmed)
}

function removeMarkedBlock(current: string, startMarker: string, endMarker: string): string {
  const lines = stripBom(current).replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => l.trim() === startMarker)
  if (start === -1) return current
  const end = lines.findIndex((l, i) => i > start && l.trim() === endMarker)
  if (end === -1) return current

  let beforeEnd = start
  while (beforeEnd > 0 && lines[beforeEnd - 1].trim() === '') beforeEnd--
  let afterStart = end + 1
  while (afterStart < lines.length && lines[afterStart].trim() === '') afterStart++

  const middle = beforeEnd > 0 && afterStart < lines.length ? [''] : []
  const remaining = [...lines.slice(0, beforeEnd), ...middle, ...lines.slice(afterStart)]
  while (remaining.length > 0 && remaining[remaining.length - 1].trim() === '') remaining.pop()

  const hasYaml = remaining.some((l) => !isIgnorableYamlLine(l.trim()))

  if (!hasYaml) {
    const docEndIdx = remaining.findIndex((l) => l.trim().startsWith('...'))
    if (docEndIdx !== -1) {
      const out = [...remaining.slice(0, docEndIdx), '[]', ...remaining.slice(docEndIdx)]
      return `${out.join('\n')}\n`
    }
    const prefix = remaining.length > 0 ? `${remaining.join('\n')}\n` : ''
    return `${prefix}[]\n`
  }
  return `${remaining.join('\n')}\n`
}

function countRawAgentSwitchEntries(yml: string): number {
  const lines = stripBom(yml).replace(/\r\n/g, '\n').split('\n')
  let count = 0
  for (const line of lines) {
    if (SERVER_NAME_RE.test(line)) count++
  }
  return count
}

function parseYamlConfigBlock(blockText: string): InspectedMcpEntry {
  const lines = blockText.replace(/\r\n/g, '\n').split('\n')
  let command: string | undefined
  let url: string | undefined
  let args: string[] | undefined
  let env: Record<string, string> | undefined

  let mode: 'none' | 'args' | 'env' = 'none'
  let modeIndent = -1

  for (const rawLine of lines) {
    const withoutComment = stripYamlComment(rawLine)
    const trimmed = withoutComment.trim()
    if (trimmed === '' || DOC_SEP_RE.test(trimmed)) continue
    const indent = rawLine.search(/\S/)

    if (mode !== 'none' && indent <= modeIndent) {
      mode = 'none'
      modeIndent = -1
    }

    if (mode === 'args') {
      if (trimmed.startsWith('-')) {
        args = args ?? []
        args.push(unquoteYamlScalar(trimmed.slice(1)))
        continue
      }
      mode = 'none'
      modeIndent = -1
    } else if (mode === 'env') {
      const kv = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*(.*)$/)
      if (kv) {
        env = env ?? {}
        env[kv[1]] = unquoteYamlScalar(kv[2])
        continue
      }
      mode = 'none'
      modeIndent = -1
    }

    const field = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/)
    if (!field) continue
    const [, key, rest] = field
    if (key === 'command') {
      command = unquoteYamlScalar(rest)
    } else if (key === 'url') {
      url = unquoteYamlScalar(rest)
    } else if (key === 'args') {
      if (rest.trim() === '') {
        mode = 'args'
        modeIndent = indent
        args = []
      } else if (rest.trim().startsWith('[') && rest.trim().endsWith(']')) {
        try {
          const parsed: unknown = JSON.parse(rest.trim())
          if (Array.isArray(parsed) && parsed.every((a) => typeof a === 'string')) {
            args = parsed
          } else {
            return { exists: true, command, url, valid: false, error: 'Invalid args array in YAML' }
          }
        } catch {
          return { exists: true, command, url, valid: false, error: 'Invalid args array in YAML' }
        }
      }
    } else if (key === 'env') {
      if (rest.trim() === '') {
        mode = 'env'
        modeIndent = indent
        env = {}
      }
    }
  }

  if (!command && !url) {
    return {
      exists: true,
      args,
      env,
      valid: false,
      error: 'DSH agent-switch entry is missing command or url'
    }
  }

  return { exists: true, command, args, env, url, valid: true }
}

function inspectCordisYaml(yml: string): InspectedMcpEntry {
  const clean = stripBom(yml).replace(/\r\n/g, '\n')
  const lines = clean.split('\n')

  const starts = lines.reduce<number[]>(
    (acc, l, i) => (l.trim() === START_MARKER ? [...acc, i] : acc),
    []
  )
  const ends = lines.reduce<number[]>(
    (acc, l, i) => (l.trim() === END_MARKER ? [...acc, i] : acc),
    []
  )

  if (starts.length > 1 || ends.length > 1) {
    return {
      exists: true,
      valid: false,
      error: 'Duplicate agent-switch marker blocks in cordis.patch.yml'
    }
  }
  if (starts.length !== ends.length || (starts.length === 1 && ends[0] <= starts[0])) {
    return {
      exists: true,
      valid: false,
      error: 'Incomplete agent-switch marker block in cordis.patch.yml'
    }
  }

  const rawCount = countRawAgentSwitchEntries(clean)
  if (rawCount > 1) {
    return {
      exists: true,
      valid: false,
      error: `Duplicate agent-switch serverName entries (${rawCount}) found in cordis.patch.yml`
    }
  }

  if (starts.length === 1) {
    const block = lines.slice(starts[0], ends[0] + 1).join('\n')
    return parseYamlConfigBlock(block)
  }

  if (rawCount === 1) {
    const snIdx = lines.findIndex((l) => SERVER_NAME_RE.test(l))
    // Extract the enclosing entry slice around serverName
    const startIdx = Math.max(0, snIdx - 4)
    let endIdx = snIdx + 1
    const baseIndent = Math.max(0, lines[snIdx].search(/\S/) - 2)
    while (endIdx < lines.length) {
      const t = lines[endIdx].trim()
      if (t !== '' && !t.startsWith('#')) {
        const ind = lines[endIdx].search(/\S/)
        if (ind < baseIndent || (ind === baseIndent && t.startsWith('-'))) break
      }
      endIdx++
    }
    return parseYamlConfigBlock(lines.slice(startIdx, endIdx).join('\n'))
  }

  return { exists: false, valid: false }
}

export function extractCordisPatchBlock(yml: string): string | null {
  return extractMarkedBlock(yml, START_MARKER, END_MARKER)
}

export function upsertCordisPatchBlock(
  current: string,
  block: string,
  filePath = 'cordis.patch.yml'
): string {
  // Automatically strip any legacy pre-1.0 cross-agent-sync marker block first.
  const cleaned =
    extractMarkedBlock(current, LEGACY_START_MARKER, LEGACY_END_MARKER) !== null
      ? removeMarkedBlock(current, LEGACY_START_MARKER, LEGACY_END_MARKER)
      : current
  const text = stripBom(cleaned).replace(/\r\n/g, '\n')
  const lines = text.split('\n')

  const starts = lines.reduce<number[]>(
    (acc, l, i) => (l.trim() === START_MARKER ? [...acc, i] : acc),
    []
  )
  const ends = lines.reduce<number[]>(
    (acc, l, i) => (l.trim() === END_MARKER ? [...acc, i] : acc),
    []
  )

  if (starts.length > 1 || ends.length > 1) {
    throw new Error(`${filePath} has duplicate agent-switch marker blocks`)
  }
  if (starts.length === 1 || ends.length === 1) {
    if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) {
      throw new Error(`${filePath} has an incomplete agent-switch marker block`)
    }
    const nextLines = [...lines.slice(0, starts[0]), ...block.split('\n'), ...lines.slice(ends[0] + 1)]
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') nextLines.pop()
    return `${nextLines.join('\n')}\n`
  }

  // Guard against duplicating an existing unmanaged agent-switch entry.
  if (countRawAgentSwitchEntries(text) > 0) {
    throw new Error(
      `${filePath} already contains an unmanaged agent-switch entry; remove or wrap it with markers before configuring MCP`
    )
  }

  const contentIndices: number[] = []
  let docEndIdx = -1
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t.startsWith('...')) {
      if (docEndIdx === -1) docEndIdx = i
      continue
    }
    if (!isIgnorableYamlLine(t)) contentIndices.push(i)
  }

  if (contentIndices.length === 0) {
    if (docEndIdx !== -1) {
      const before = lines.slice(0, docEndIdx)
      while (before.length > 0 && before[before.length - 1].trim() === '') before.pop()
      const after = lines.slice(docEndIdx)
      while (after.length > 0 && after[after.length - 1].trim() === '') after.pop()
      return `${[...before, block, ...after].join('\n')}\n`
    }
    const kept = [...lines]
    while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
    const prefix = kept.length > 0 ? `${kept.join('\n')}\n` : ''
    return `${prefix}${block}\n`
  }

  if (contentIndices.length === 1) {
    const idx = contentIndices[0]
    const emptyMatch = lines[idx].trim().match(EMPTY_ARRAY_LINE_RE)
    if (emptyMatch) {
      const trailingComment = emptyMatch[1]
      const replacement = trailingComment
        ? [trailingComment, ...block.split('\n')]
        : block.split('\n')
      const nextLines = [...lines.slice(0, idx), ...replacement, ...lines.slice(idx + 1)]
      while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') nextLines.pop()
      return `${nextLines.join('\n')}\n`
    }
  }

  if (!lines[contentIndices[0]].trim().startsWith('-')) {
    throw new Error(
      `${filePath} is not a standard YAML patch array; fix it manually before configuring MCP`
    )
  }

  if (docEndIdx !== -1) {
    const before = lines.slice(0, docEndIdx)
    while (before.length > 0 && before[before.length - 1].trim() === '') before.pop()
    const after = lines.slice(docEndIdx)
    while (after.length > 0 && after[after.length - 1].trim() === '') after.pop()
    return `${before.join('\n')}\n\n${block}\n${after.join('\n')}\n`
  }

  const trimmed = text.replace(/\n+$/, '')
  return `${trimmed}\n\n${block}\n`
}

export function removeCordisPatchBlock(current: string): string {
  let next = removeMarkedBlock(current, START_MARKER, END_MARKER)
  next = removeMarkedBlock(next, LEGACY_START_MARKER, LEGACY_END_MARKER)
  return next
}

export function createDeepSeekHarnessAdapter(paths: DeepSeekHarnessPaths = {}): AgentAdapter {
  const home = paths.home ?? (process.env.DSH_HOME || join(homedir(), '.dsh'))
  const configPath = (): string => join(home, 'cordis.patch.yml')

  function inspectMcpConfig(): InspectedMcpEntry {
    const p = configPath()
    if (!existsSync(p)) return { exists: false, valid: false }
    return inspectCordisYaml(readFileSync(p, 'utf8'))
  }

  return {
    id: 'deepseek-harness',
    displayName: 'DeepSeek Harness',

    detectInstallation(): boolean {
      return existsSync(home)
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'AGENTS.md'),
        agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Shared agent rules (DeepSeek Harness loads AGENTS.md natively)'
      )
    },

    inspectMcpConfig,

    mcpConfigStatus(
      _projectRoot?: string,
      _projectId?: string,
      expected?: ExpectedMcpConfig
    ): McpConfigStatus {
      const p = configPath()
      const yml = existsSync(p) ? readFileSync(p, 'utf8') : ''
      const inspected = inspectCordisYaml(yml)
      const legacyBlock = extractMarkedBlock(yml, LEGACY_START_MARKER, LEGACY_END_MARKER)
      const env = inspected.env
      const isLegacyProjectScoped =
        inspected.exists && Boolean(env?.AGENT_SWITCH_PROJECT_ID || env?.CAS_PROJECT_ID)
      const isGlobal = inspected.exists && inspected.valid && !isLegacyProjectScoped
      const mismatches = isGlobal ? compareMcpEntry(inspected, expected) : []

      const hints: string[] = []
      let needsRepair = false

      if (inspected.exists && !inspected.valid) {
        needsRepair = true
        hints.push(inspected.error ?? 'YAML 配置条目无效，建议重新配置修复')
      } else if (isLegacyProjectScoped) {
        needsRepair = true
        hints.push('检测到旧版单项目绑定条目，重新配置将升级为全局模式')
      } else if (mismatches.length > 0) {
        needsRepair = true
        hints.push(`MCP 配置路径或参数不匹配（${mismatches.join(', ')}），建议重新配置修复`)
      }

      if (legacyBlock !== null) {
        hints.push('检测到旧版配置，重新配置将自动迁移清理')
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
      const current = existsSync(p) ? readFileSync(p, 'utf8') : ''
      const next = upsertCordisPatchBlock(current, renderPatchBlock(cfg), p)
      return planWrite({
        path: p,
        content: next,
        description: 'DeepSeek Harness global MCP config (~/.dsh/cordis.patch.yml)'
      })
    },

    removeMcpConfig(_projectRoot?: string, projectId?: string): void {
      if (projectId) return // DSH uses global patch layer only; keep global server intact
      const p = configPath()
      if (!existsSync(p)) return
      const current = readFileSync(p, 'utf8')
      if (
        extractCordisPatchBlock(current) === null &&
        extractMarkedBlock(current, LEGACY_START_MARKER, LEGACY_END_MARKER) === null
      ) {
        return
      }
      const next = removeCordisPatchBlock(current)
      applyWrite(
        planWrite({
          path: p,
          content: next,
          description: 'remove agent-switch entry from DeepSeek Harness cordis.patch.yml'
        })
      )
    }
  }
}
