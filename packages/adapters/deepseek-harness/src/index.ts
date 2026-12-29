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
 *   expressions byte-for-byte, and emit `[]` when removing the final entry.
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
  planWrite,
  type AgentAdapter,
  type GeneratedFile,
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

function yamlQuoted(s: string): string {
  return JSON.stringify(s)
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
  const lines = yml.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => l.trim() === startMarker)
  if (start === -1) return null
  const end = lines.findIndex((l, i) => i > start && l.trim() === endMarker)
  if (end === -1) return null
  return lines.slice(start, end + 1).join('\n')
}

function removeMarkedBlock(current: string, startMarker: string, endMarker: string): string {
  const lines = current.replace(/\r\n/g, '\n').split('\n')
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

  const hasYaml = remaining.some((l) => {
    const t = l.trim()
    return t !== '' && !t.startsWith('#')
  })

  if (!hasYaml) {
    const prefix = remaining.length > 0 ? `${remaining.join('\n')}\n` : ''
    return `${prefix}[]\n`
  }
  return `${remaining.join('\n')}\n`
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
  const text = cleaned.replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l.trim() === START_MARKER)
  const end = lines.findIndex((l) => l.trim() === END_MARKER)

  if (start !== -1 || end !== -1) {
    if (start === -1 || end === -1 || end <= start) {
      throw new Error(`${filePath} has an incomplete agent-switch marker block`)
    }
    const nextLines = [...lines.slice(0, start), ...block.split('\n'), ...lines.slice(end + 1)]
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') nextLines.pop()
    return `${nextLines.join('\n')}\n`
  }

  const nonCommentIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t !== '' && !t.startsWith('#')) nonCommentIndices.push(i)
  }

  if (nonCommentIndices.length === 0) {
    const kept = [...lines]
    while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
    const prefix = kept.length > 0 ? `${kept.join('\n')}\n` : ''
    return `${prefix}${block}\n`
  }

  if (nonCommentIndices.length === 1 && lines[nonCommentIndices[0]].trim() === '[]') {
    const idx = nonCommentIndices[0]
    const nextLines = [...lines.slice(0, idx), ...block.split('\n'), ...lines.slice(idx + 1)]
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') nextLines.pop()
    return `${nextLines.join('\n')}\n`
  }

  if (!lines[nonCommentIndices[0]].trim().startsWith('-')) {
    throw new Error(
      `${filePath} is not a standard YAML patch array; fix it manually before configuring MCP`
    )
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

  return {
    id: 'deepseek-harness',
    displayName: 'DeepSeek Harness',

    detectInstallation(): boolean {
      return existsSync(home)
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return {
        path: join(projectRoot, 'AGENTS.md'),
        content: agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        description: 'Shared agent rules (DeepSeek Harness loads AGENTS.md natively)'
      }
    },

    mcpConfigStatus(): McpConfigStatus {
      const p = configPath()
      const yml = existsSync(p) ? readFileSync(p, 'utf8') : ''
      const block = extractCordisPatchBlock(yml)
      const legacyBlock = extractMarkedBlock(yml, LEGACY_START_MARKER, LEGACY_END_MARKER)
      const hasRawEntry =
        /@deepseek-ai\/dsh-mcp-client/.test(yml) &&
        /serverName:\s*["']?agent-switch["']?/.test(yml)
      const isGlobal =
        (block !== null &&
          !block.includes('AGENT_SWITCH_PROJECT_ID') &&
          !block.includes('CAS_PROJECT_ID')) ||
        (block === null &&
          hasRawEntry &&
          !yml.includes('AGENT_SWITCH_PROJECT_ID') &&
          !yml.includes('CAS_PROJECT_ID'))

      return {
        configured: isGlobal,
        path: p,
        shadowed: false,
        detail:
          legacyBlock !== null ? '检测到旧版配置，重新配置将自动迁移清理' : undefined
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
