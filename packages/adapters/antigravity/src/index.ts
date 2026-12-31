/**
 * Antigravity adapter (Global MCP Hub).
 *
 * Verified facts (Antigravity on this machine):
 * - Global user-level MCP config lives in `~/.gemini/config/mcp_config.json`
 *   under `mcpServers` (`{command, args, env}`). Empty 0-byte files may exist
 *   on fresh installs and are treated as `{}`.
 * - Workspace rules: natively discovers `AGENTS.md` (as well as `GEMINI.md`)
 *   walking up from cwd to the repo root, so sharing `AGENTS.md` avoids
 *   duplicate rule injection.
 * - Conversations: `~/.gemini/antigravity/conversation_summaries.db` +
 *   `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript*.jsonl`.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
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

export interface AntigravityPaths {
  /** Antigravity data dir, defaults to ~/.gemini/antigravity. */
  dataDir?: string
  /** Config dir, defaults to ~/.gemini/config (or <dataDir>/config when dataDir is injected). */
  configDir?: string
  /** Explicit mcp_config.json path override. */
  configPath?: string
}

function isExistingDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function createAntigravityAdapter(paths: AntigravityPaths = {}): AgentAdapter {
  const dataDir = paths.dataDir ?? join(homedir(), '.gemini', 'antigravity')
  const configDir =
    paths.configDir ??
    (paths.dataDir ? join(paths.dataDir, 'config') : join(homedir(), '.gemini', 'config'))
  const userConfig = paths.configPath ?? join(configDir, 'mcp_config.json')

  function readConfigState(): {
    exists: boolean
    parsed: Record<string, unknown> | null
    servers: Record<string, unknown> | undefined
    error?: string
  } {
    if (!existsSync(userConfig)) {
      return { exists: false, parsed: null, servers: undefined }
    }
    const raw = readFileSync(userConfig, 'utf8')
    const parsed = safeParseJson(raw)
    if (!parsed) {
      return {
        exists: true,
        parsed: null,
        servers: undefined,
        error: `${userConfig} is not a valid JSON object`
      }
    }
    if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
      return {
        exists: true,
        parsed,
        servers: undefined,
        error: `${userConfig} has a non-object mcpServers field`
      }
    }
    return {
      exists: true,
      parsed,
      servers: parsed.mcpServers as Record<string, unknown> | undefined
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
    id: 'antigravity',
    displayName: 'Antigravity',

    detectInstallation(): boolean {
      // Only trust Antigravity's own dataDir; ~/.gemini/config may exist for other Gemini tools.
      return isExistingDirectory(dataDir)
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'AGENTS.md'),
        agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Shared agent rules (Antigravity discovers AGENTS.md natively)'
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
          path: userConfig,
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
        path: userConfig,
        shadowed: false,
        needsRepair: needsRepair || undefined,
        detail: hints.join('；') || undefined
      }
    },

    planMcpConfig(_projectRoot: string, cfg: McpServerConfig): WritePlan {
      const current = existsSync(userConfig) ? readFileSync(userConfig, 'utf8') : null
      const parsed = current !== null ? safeParseJson(current) : null
      if (current !== null && parsed === null) {
        throw new Error(`${userConfig} is not valid JSON; fix it manually before configuring MCP`)
      }

      const root = parsed ?? {}
      if (root.mcpServers !== undefined && !isPlainObject(root.mcpServers)) {
        throw new Error(
          `${userConfig} has a non-object mcpServers field; fix it manually before configuring MCP`
        )
      }
      const servers = { ...((root.mcpServers as Record<string, unknown> | undefined) ?? {}) }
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
        command: cfg.nodePath ?? process.execPath,
        args: [cfg.serverEntry],
        env
      }

      return planWrite({
        path: userConfig,
        content: `${JSON.stringify({ ...root, mcpServers: servers }, null, 2)}\n`,
        description: 'Antigravity global MCP config (~/.gemini/config/mcp_config.json)'
      })
    },

    removeMcpConfig(_projectRoot?: string, projectId?: string): void {
      if (!existsSync(userConfig)) return
      const parsed = safeParseJson(readFileSync(userConfig, 'utf8'))
      const servers = isPlainObject(parsed?.mcpServers) ? parsed.mcpServers : undefined
      if (!parsed || !servers) return

      const nextServers = { ...servers }
      let changed = false
      if (projectId) {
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

      applyWrite(
        planWrite({
          path: userConfig,
          content: `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`,
          description: 'remove agent-switch entries from Antigravity MCP config'
        })
      )
    }
  }
}
