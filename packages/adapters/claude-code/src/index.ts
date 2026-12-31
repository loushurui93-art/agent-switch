/**
 * Claude Code adapter (Stage 1 Global MCP Hub).
 *
 * Verified facts (Claude Code on this machine):
 * - Global user-level MCP config lives in `~/.claude.json` (or
 *   `$CLAUDE_CONFIG_DIR/.claude.json` when `CLAUDE_CONFIG_DIR` is set) under
 *   `mcpServers` (`{command, args, env}`). Writing one global `agent-switch`
 *   entry works across all projects without duplicating per-project `.mcp.json`.
 * - Rules: `CLAUDE.md` at the project root supports `@path` imports, so we
 *   generate a fenced CLAUDE.md section importing the shared AGENTS.md (single
 *   source of truth across agents) while preserving user rules.
 * - Conversations: `~/.claude/projects/<encoded-path>/<uuid>.jsonl`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  GLOBAL_SERVER_NAME,
  RULES_END_MARKER,
  RULES_START_MARKER,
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

export interface ClaudePaths {
  /** Claude home, defaults to $CLAUDE_CONFIG_DIR or ~/.claude (tests inject a temp dir). */
  home?: string
  /** User-level config file path, defaults to ~/.claude.json (or <home>/.claude.json when home or CLAUDE_CONFIG_DIR is set). */
  configPath?: string
}

const LEGACY_PROJECT_MCP_FILE = '.mcp.json'

function claudeMdContent(projectName: string): string {
  return [
    RULES_START_MARKER,
    `# ${projectName} — shared agent rules`,
    '',
    '<!-- managed by agent-switch -->',
    '',
    'This project keeps its shared context in Agent Switch.',
    'The canonical rules live in AGENTS.md and are imported below — edit them there.',
    '',
    '@AGENTS.md',
    RULES_END_MARKER,
    ''
  ].join('\n')
}

export function createClaudeCodeAdapter(paths: ClaudePaths = {}): AgentAdapter {
  const resolveHome = (): string => {
    if (paths.home) return paths.home
    const envDir = process.env.CLAUDE_CONFIG_DIR?.trim()
    return envDir ? envDir : join(homedir(), '.claude')
  }

  const resolveUserConfig = (): string => {
    if (paths.configPath) return paths.configPath
    if (paths.home) return join(paths.home, '.claude.json')
    const envDir = process.env.CLAUDE_CONFIG_DIR?.trim()
    return envDir ? join(envDir, '.claude.json') : join(homedir(), '.claude.json')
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
    const parsed = safeParseJson(readFileSync(p, 'utf8'))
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
    id: 'claude-code',
    displayName: 'Claude Code',

    detectInstallation(): boolean {
      return existsSync(resolveHome())
    },

    rulesFile(projectRoot: string): GeneratedFile {
      return buildRulesFile(
        join(projectRoot, 'CLAUDE.md'),
        claudeMdContent(projectRoot.split(/[\\/]/).pop() || 'project'),
        'Claude Code rules (imports the shared AGENTS.md via @AGENTS.md)'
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
        const projMcp = join(projectRoot, LEGACY_PROJECT_MCP_FILE)
        const projParsed = existsSync(projMcp) ? safeParseJson(readFileSync(projMcp, 'utf8')) : null
        const projServers = isPlainObject(projParsed?.mcpServers)
          ? projParsed.mcpServers
          : undefined
        if (projServers && GLOBAL_SERVER_NAME in projServers) {
          shadowed = true
          shadowedBy = projMcp
        }
        if (projectId && projServers) {
          legacyProject =
            serverNameFor(projectId) in projServers ||
            legacyServerNameFor(projectId) in projServers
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
        hints.push(`项目级 .mcp.json 中存在同名 ${GLOBAL_SERVER_NAME} 条目，可能覆盖全局配置`)
      }
      if (legacyUser.length > 0) {
        hints.push(`检测到 ${legacyUser.length} 条旧版全局配置，重新配置将自动合并清理`)
      }
      if (legacyProject) {
        hints.push('项目内仍存在旧版 .mcp.json 条目，可手动清理或移除项目时自动删除')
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
        description: 'Claude Code global MCP config (~/.claude.json)'
      })
    },

    removeMcpConfig(projectRoot?: string, projectId?: string): void {
      const userConfig = resolveUserConfig()
      if (projectId) {
        const legacyNames = [serverNameFor(projectId), legacyServerNameFor(projectId)]
        if (projectRoot) {
          const projMcp = join(projectRoot, LEGACY_PROJECT_MCP_FILE)
          if (existsSync(projMcp)) {
            const parsed = safeParseJson(readFileSync(projMcp, 'utf8'))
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
                    path: projMcp,
                    content: `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`,
                    description: 'remove legacy agent-switch entry from .mcp.json'
                  })
                )
              }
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
                  description: 'remove legacy agent-switch entry'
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
          description: 'remove agent-switch entries'
        })
      )
    }
  }
}

export { claudeMdContent }
