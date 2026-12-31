/**
 * ZCode adapter (Stage 1 Global MCP Hub).
 *
 * Verified facts (desktop 3.18.x, zcode-guide/diagnosing-mcp + real-machine
 * testing 2026-11-16):
 * - Writes a SINGLE global `agent-switch` entry into user-level
 *   `~/.zcode/cli/config.json` (`mcp.servers`), auto-cleaning any legacy
 *   `cross-agent-sync` or per-project `*-<pid8>` entries.
 * - Strict schema: unknown keys drop the whole server entry; stdio takes
 *   `command` (string) + `args[]` + `env`; no `${...}` expansion →
 *   absolute paths only.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AGENTS_MD_MARKER,
  GLOBAL_SERVER_NAME,
  agentsMdContent,
  applyWrite,
  buildRulesFile,
  compareMcpEntry,
  inspectJsonMcpEntry,
  isLegacyServerKey,
  isPlainObject,
  legacyServerNameFor,
  planWrite,
  safeParseJson,
  serverNameFor,
  type AgentAdapter,
  type ExpectedMcpConfig,
  type GeneratedFile,
  type InspectedMcpEntry,
  type McpConfigStatus,
  type McpServerConfig,
  type WritePlan
} from '@agent-switch/adapter-common'

export { serverNameFor }

export interface ZcodePaths {
  /** ZCode home, defaults to ~/.zcode (tests inject a temp dir). */
  home?: string
}

function userConfigPath(home: string): string {
  return join(home, 'cli', 'config.json')
}

export function createZcodeAdapter(paths: ZcodePaths = {}): AgentAdapter {
  const home = paths.home ?? join(homedir(), '.zcode')

  function readConfigState(): {
    path: string
    exists: boolean
    parsed: Record<string, unknown> | null
    mcp: Record<string, unknown> | undefined
    servers: Record<string, unknown> | undefined
    error?: string
  } {
    const p = userConfigPath(home)
    if (!existsSync(p)) {
      return { path: p, exists: false, parsed: null, mcp: undefined, servers: undefined }
    }
    const parsed = safeParseJson(readFileSync(p, 'utf8'))
    if (!parsed) {
      return {
        path: p,
        exists: true,
        parsed: null,
        mcp: undefined,
        servers: undefined,
        error: `${p} is not a valid JSON object`
      }
    }
    if (parsed.mcp !== undefined && !isPlainObject(parsed.mcp)) {
      return {
        path: p,
        exists: true,
        parsed,
        mcp: undefined,
        servers: undefined,
        error: `${p} has a non-object mcp field`
      }
    }
    const mcp = parsed.mcp as Record<string, unknown> | undefined
    if (mcp?.servers !== undefined && !isPlainObject(mcp.servers)) {
      return {
        path: p,
        exists: true,
        parsed,
        mcp,
        servers: undefined,
        error: `${p} has a non-object mcp.servers field`
      }
    }
    return {
      path: p,
      exists: true,
      parsed,
      mcp,
      servers: mcp?.servers as Record<string, unknown> | undefined
    }
  }

  function inspectMcpConfig(): InspectedMcpEntry {
    const state = readConfigState()
    if (state.error) {
      return { exists: true, valid: false, error: state.error }
    }
    return inspectJsonMcpEntry(state.servers?.[GLOBAL_SERVER_NAME])
  }

  return {
    id: 'zcode',
    displayName: 'ZCode',

    detectInstallation(): boolean {
      return existsSync(home)
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'AGENTS.md'),
        agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Shared agent rules (ZCode reads AGENTS.md natively)'
      )
    },

    inspectMcpConfig,

    mcpConfigStatus(
      _projectRoot?: string,
      _projectId?: string,
      expected?: ExpectedMcpConfig
    ): McpConfigStatus {
      const state = readConfigState()
      if (state.error) {
        return {
          configured: false,
          path: state.path,
          shadowed: false,
          needsRepair: true,
          detail: state.error
        }
      }

      const inspected = inspectJsonMcpEntry(state.servers?.[GLOBAL_SERVER_NAME])
      const env = inspected.env
      const isLegacyProjectScoped =
        inspected.exists && Boolean(env?.AGENT_SWITCH_PROJECT_ID || env?.CAS_PROJECT_ID)
      const isGlobal = inspected.exists && inspected.valid && !isLegacyProjectScoped
      const mismatches = isGlobal ? compareMcpEntry(inspected, expected) : []

      const legacyKeys = Object.keys(state.servers ?? {}).filter((k) => isLegacyServerKey(k))
      const hints: string[] = []
      let needsRepair = false

      if (inspected.exists && !inspected.valid) {
        needsRepair = true
        hints.push(inspected.error ?? 'MCP 配置条目无效，建议重新配置修复')
      } else if (isLegacyProjectScoped) {
        needsRepair = true
        hints.push('检测到旧版单项目绑定条目，重新配置将升级为全局模式')
      } else if (mismatches.length > 0) {
        needsRepair = true
        hints.push(`MCP 配置路径或参数不匹配（${mismatches.join(', ')}），建议重新配置修复`)
      }

      if (legacyKeys.length > 0) {
        hints.push(`检测到 ${legacyKeys.length} 条旧版配置，重新配置将自动合并清理`)
      }

      return {
        configured: isGlobal,
        path: state.path,
        shadowed: false,
        needsRepair: needsRepair || undefined,
        detail: hints.join('；') || undefined
      }
    },

    planMcpConfig(_projectRoot: string, cfg: McpServerConfig): WritePlan {
      const abs = userConfigPath(home)
      const current = existsSync(abs) ? readFileSync(abs, 'utf8') : null
      const parsed = current !== null ? safeParseJson(current) : null
      if (current !== null && parsed === null) {
        // Guide §9.3: parse failure → refuse to touch the file.
        throw new Error(
          `${abs} is not valid JSON; fix or remove it manually before configuring MCP`
        )
      }

      const root = parsed ?? {}
      if (root.mcp !== undefined && !isPlainObject(root.mcp)) {
        throw new Error(
          `${abs} has a non-object mcp field; fix or remove it manually before configuring MCP`
        )
      }
      const mcp = (root.mcp as Record<string, unknown> | undefined) ?? {}
      if (mcp.servers !== undefined && !isPlainObject(mcp.servers)) {
        throw new Error(
          `${abs} has a non-object mcp.servers field; fix or remove it manually before configuring MCP`
        )
      }
      const servers = { ...((mcp.servers as Record<string, unknown> | undefined) ?? {}) }
      for (const k of Object.keys(servers)) {
        if (isLegacyServerKey(k)) delete servers[k]
      }
      const env: Record<string, string> = {
        ...(cfg.extraEnv ?? {}),
        AGENT_SWITCH_DB_PATH: cfg.dbPath,
        AGENT_SWITCH_AGENT_ID: cfg.agentId
      }
      if (cfg.projectId) env.AGENT_SWITCH_PROJECT_ID = cfg.projectId

      servers[GLOBAL_SERVER_NAME] = {
        type: 'stdio',
        command: cfg.nodePath ?? process.execPath,
        args: [cfg.serverEntry],
        env
      }

      const next = { ...root, mcp: { ...mcp, servers } }
      return planWrite({
        path: abs,
        content: `${JSON.stringify(next, null, 2)}\n`,
        description: 'ZCode global MCP config (~/.zcode/cli/config.json)'
      })
    },

    removeMcpConfig(_projectRoot?: string, projectId?: string): void {
      const abs = userConfigPath(home)
      if (!existsSync(abs)) return
      const parsed = safeParseJson(readFileSync(abs, 'utf8'))
      if (!parsed || !isPlainObject(parsed.mcp)) return
      const mcp = parsed.mcp
      if (!isPlainObject(mcp.servers)) return
      const servers = mcp.servers

      const nextServers = { ...servers }
      let changed = false
      if (projectId) {
        // Only remove legacy per-project entries; keep the shared global server intact.
        for (const legacyName of [serverNameFor(projectId), legacyServerNameFor(projectId)]) {
          if (legacyName in nextServers) {
            delete nextServers[legacyName]
            changed = true
          }
        }
      } else {
        if (GLOBAL_SERVER_NAME in nextServers) {
          delete nextServers[GLOBAL_SERVER_NAME]
          changed = true
        }
        for (const k of Object.keys(nextServers)) {
          if (isLegacyServerKey(k)) {
            delete nextServers[k]
            changed = true
          }
        }
      }
      if (!changed) return

      const plan = planWrite({
        path: abs,
        content: `${JSON.stringify({ ...parsed, mcp: { ...mcp, servers: nextServers } }, null, 2)}\n`,
        description: 'remove agent-switch entries'
      })
      applyWrite(plan)
    }
  }
}

export { AGENTS_MD_MARKER }
