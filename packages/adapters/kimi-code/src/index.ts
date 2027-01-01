/**
 * Kimi Code adapter (Global MCP Hub).
 *
 * Verified facts (Kimi Code Desktop v1.6.0 / CLI v2 on this machine + docs):
 * - Primary home: `$KIMI_CODE_HOME` or `~/.kimi-code`.
 * - Legacy Python `kimi-cli` fallback: `$KIMI_SHARE_DIR` or `~/.kimi` (only
 *   when `~/.kimi-code` does not exist and the legacy directory exists).
 * - Global user-level MCP config: `<home>/mcp.json` under `mcpServers`
 *   (`{ command, args, env }`). Empty 0-byte / BOM-prefixed files are treated
 *   as `{}`.
 * - Project-level MCP shadowing: `<projectRoot>/.kimi-code/mcp.json` (and
 *   legacy `<projectRoot>/.kimi/mcp.json`).
 * - Workspace rules: natively discovers `AGENTS.md` (tracked in `wire.jsonl`
 *   `changeNotifier.snapshot.agentsMdHash`).
 * - Conversations: `<home>/sessions/<workspace-id>/<session-id>/agents/main/wire.jsonl`
 *   + `state.json` (v2), or `<legacyHome>/sessions/<hash>/<session-id>/context.jsonl`.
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

export interface KimiCodePaths {
  /** Primary Kimi Code home, defaults to $KIMI_CODE_HOME or ~/.kimi-code. */
  home?: string
  /** Explicit mcp.json path override. */
  configPath?: string
  /** Legacy Python kimi-cli share dir fallback, defaults to $KIMI_SHARE_DIR or ~/.kimi. */
  legacyHome?: string
}

const PROJECT_MCP_RELATIVE_PATHS = [
  join('.kimi-code', 'mcp.json'),
  join('.kimi', 'mcp.json')
]

function isExistingDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function createKimiCodeAdapter(paths: KimiCodePaths = {}): AgentAdapter {
  const resolveLegacyHome = (): string => {
    if (paths.legacyHome) return paths.legacyHome
    const envDir = process.env.KIMI_SHARE_DIR?.trim()
    return envDir ? envDir : join(homedir(), '.kimi')
  }

  const resolveHome = (): string => {
    if (paths.home) return paths.home
    const envDir = process.env.KIMI_CODE_HOME?.trim()
    if (envDir) return envDir
    const defaultHome = join(homedir(), '.kimi-code')
    if (isExistingDirectory(defaultHome)) return defaultHome
    const legacy = resolveLegacyHome()
    if (isExistingDirectory(legacy)) return legacy
    return defaultHome
  }

  const resolveUserConfig = (): string => {
    if (paths.configPath) return paths.configPath
    return join(resolveHome(), 'mcp.json')
  }

  function readConfigState(): {
    path: string
    exists: boolean
    parsed: Record<string, unknown> | null
    servers: Record<string, unknown> | undefined
    error?: string
  } {
    const p = resolveUserConfig()
    if (!existsSync(p)) {
      return { path: p, exists: false, parsed: null, servers: undefined }
    }
    const raw = readFileSync(p, 'utf8')
    const parsed = safeParseJson(raw)
    if (!parsed) {
      return {
        path: p,
        exists: true,
        parsed: null,
        servers: undefined,
        error: `${p} is not a valid JSON object`
      }
    }
    if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
      return {
        path: p,
        exists: true,
        parsed,
        servers: undefined,
        error: `${p} has a non-object mcpServers field`
      }
    }
    return {
      path: p,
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
    id: 'kimi-code',
    displayName: 'Kimi Code',

    detectInstallation(): boolean {
      return isExistingDirectory(resolveHome())
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'AGENTS.md'),
        agentsMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Shared agent rules (Kimi Code discovers AGENTS.md natively)'
      )
    },

    inspectMcpConfig,

    mcpConfigStatus(
      projectRoot?: string,
      projectId?: string,
      expected?: ExpectedMcpConfig
    ): McpConfigStatus {
      const state = readConfigState()
      let shadowed = false
      let shadowedBy: string | undefined
      let legacyProject = false

      if (projectRoot) {
        for (const rel of PROJECT_MCP_RELATIVE_PATHS) {
          const projMcp = join(projectRoot, rel)
          if (!existsSync(projMcp)) continue
          const projParsed = safeParseJson(readFileSync(projMcp, 'utf8'))
          const projServers = isPlainObject(projParsed?.mcpServers)
            ? projParsed.mcpServers
            : undefined
          if (!projServers) continue
          if (!shadowed && GLOBAL_SERVER_NAME in projServers) {
            shadowed = true
            shadowedBy = projMcp
          }
          if (projectId) {
            if (
              serverNameFor(projectId) in projServers ||
              legacyServerNameFor(projectId) in projServers
            ) {
              legacyProject = true
            }
          }
        }
      }

      if (state.error) {
        return {
          configured: false,
          path: state.path,
          shadowed,
          shadowedBy,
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

      const legacyUser = Object.keys(state.servers ?? {}).filter((k) => isLegacyServerKey(k))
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

      if (shadowed) {
        hints.push(`项目级 ${shadowedBy} 中存在同名 ${GLOBAL_SERVER_NAME} 条目，可能覆盖全局配置`)
      }
      if (legacyUser.length > 0) {
        hints.push(`检测到 ${legacyUser.length} 条旧版全局配置，重新配置将自动合并清理`)
      }
      if (legacyProject) {
        hints.push('项目内仍存在旧版 mcp.json 条目，可手动清理或移除项目时自动删除')
      }

      return {
        configured: isGlobal,
        path: state.path,
        shadowed,
        shadowedBy,
        needsRepair: needsRepair || undefined,
        detail: hints.join('；') || undefined
      }
    },

    planMcpConfig(_projectRoot: string, cfg: McpServerConfig): WritePlan {
      const userConfig = resolveUserConfig()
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
        description: 'Kimi Code global MCP config (~/.kimi-code/mcp.json)'
      })
    },

    removeMcpConfig(projectRoot?: string, projectId?: string): void {
      const userConfig = resolveUserConfig()
      if (projectId) {
        const legacyNames = [serverNameFor(projectId), legacyServerNameFor(projectId)]
        if (projectRoot) {
          for (const rel of PROJECT_MCP_RELATIVE_PATHS) {
            const projMcp = join(projectRoot, rel)
            if (!existsSync(projMcp)) continue
            const parsed = safeParseJson(readFileSync(projMcp, 'utf8'))
            const servers = isPlainObject(parsed?.mcpServers) ? parsed.mcpServers : undefined
            if (!parsed || !servers) continue
            const nextServers = { ...servers }
            let removed = false
            for (const name of legacyNames) {
              if (name in nextServers) {
                delete nextServers[name]
                removed = true
              }
            }
            if (removed) {
              applyWrite(
                planWrite({
                  path: projMcp,
                  content: `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`,
                  description: `remove legacy agent-switch entry from ${rel}`
                })
              )
            }
          }
        }
        if (existsSync(userConfig)) {
          const parsed = safeParseJson(readFileSync(userConfig, 'utf8'))
          const servers = isPlainObject(parsed?.mcpServers) ? parsed.mcpServers : undefined
          if (parsed && servers) {
            const nextServers = { ...servers }
            let removed = false
            for (const name of legacyNames) {
              if (name in nextServers) {
                delete nextServers[name]
                removed = true
              }
            }
            if (removed) {
              applyWrite(
                planWrite({
                  path: userConfig,
                  content: `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`,
                  description: 'remove legacy agent-switch entry from Kimi Code MCP config'
                })
              )
            }
          }
        }
        return
      }

      if (!existsSync(userConfig)) return
      const parsed = safeParseJson(readFileSync(userConfig, 'utf8'))
      const servers = isPlainObject(parsed?.mcpServers) ? parsed.mcpServers : undefined
      if (!parsed || !servers) return
      const nextServers = { ...servers }
      let changed = false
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
      if (!changed) return
      applyWrite(
        planWrite({
          path: userConfig,
          content: `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`,
          description: 'remove agent-switch entries from Kimi Code MCP config'
        })
      )
    }
  }
}
