/**
 * Agent onboarding IPC: adapters for ZCode, Codex, Claude Code, Antigravity &
 * DeepSeek Harness, preview/apply with content-hash confirmation (the UI
 * previews a plan; apply re-plans and refuses when the file changed in between).
 *
 * Stage 1: MCP runs as a single global `agent-switch` server per agent
 * (no `projectId` required); rules files (`AGENTS.md` / `CLAUDE.md`) stay
 * per-project and use fenced managed merges so user rules are preserved.
 */

import { createHash } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import {
  applyWrite,
  hasManagedRulesFile,
  planWrite,
  type AgentAdapter,
  type ExpectedMcpConfig,
  type WritePlan
} from '@agent-switch/adapter-common'
import { createZcodeAdapter } from '@agent-switch/adapter-zcode'
import { createCodexAdapter } from '@agent-switch/adapter-codex'
import { createClaudeCodeAdapter } from '@agent-switch/adapter-claude-code'
import { createAntigravityAdapter } from '@agent-switch/adapter-antigravity'
import { createDeepSeekHarnessAdapter } from '@agent-switch/adapter-deepseek-harness'
import { createKimiCodeAdapter } from '@agent-switch/adapter-kimi-code'
import * as core from '@agent-switch/core'
import { appError, type AgentKind } from '@agent-switch/shared'
import { db } from './services'

export const adapters: Record<AgentKind, AgentAdapter> = {
  zcode: createZcodeAdapter(),
  codex: createCodexAdapter(),
  'claude-code': createClaudeCodeAdapter(),
  antigravity: createAntigravityAdapter(),
  'deepseek-harness': createDeepSeekHarnessAdapter(),
  'kimi-code': createKimiCodeAdapter()
}

/** Absolute entry of the bundled MCP server. */
export function serverEntry(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'mcp-server', 'start.js')
  }
  const root = join(app.getAppPath(), '..', '..')
  return join(root, 'packages', 'mcp-server', 'dist', 'start.js')
}

/** Build the global MCP server launch config for an agent (used by onboarding + doctor). */
export function mcpConfigFor(agentId: AgentKind): Parameters<AgentAdapter['planMcpConfig']>[1] {
  return {
    dbPath: join(app.getPath('userData'), 'agent-switch.db'),
    agentId,
    serverEntry: serverEntry(),
    // process.execPath is electron.exe in dev AND packaged — always run the
    // MCP server in plain-Node mode, never as a full Electron app
    nodePath: process.execPath,
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

/** Build the expected launch config used to detect stale/moved connection entries. */
export function expectedMcpFor(agentId: AgentKind): ExpectedMcpConfig {
  const cfg = mcpConfigFor(agentId)
  return {
    command: cfg.nodePath ?? process.execPath,
    args: [cfg.serverEntry],
    env: {
      ...(cfg.extraEnv ?? {}),
      AGENT_SWITCH_DB_PATH: cfg.dbPath,
      AGENT_SWITCH_AGENT_ID: cfg.agentId
    }
  }
}

function friendlyStatusDetail(raw?: string): string | undefined {
  if (!raw) return undefined
  return raw
    .replace(/\bMCP 配置路径或参数不匹配\b/g, '连接路径已过期')
    .replace(/\bMCP 配置条目无效\b/g, '连接配置已损坏')
    .replace(/\bMCP\b/g, '连接')
    .replace(/\bTOML\b/g, '配置文件')
    .replace(/\bYAML\b/g, '配置文件')
}

export function agentsStatus(projectId?: string): unknown {
  const p = projectId ? core.getProject(db(), projectId) : null
  return {
    project: p ? { id: p.id, name: p.name, rootPath: p.rootPath } : null,
    agents: (Object.keys(adapters) as AgentKind[]).map((id) => {
      const a = adapters[id]
      const rulesPath = p ? a.rulesFile(p.rootPath).path : ''
      const rawStatus = a.mcpConfigStatus(p?.rootPath, p?.id, expectedMcpFor(id))
      return {
        id,
        displayName: a.displayName,
        installed: a.detectInstallation(),
        rulesPath,
        rulesWritten: rulesPath ? hasManagedRulesFile(rulesPath) : false,
        mcp: {
          ...rawStatus,
          detail: friendlyStatusDetail(rawStatus.detail)
        }
      }
    })
  }
}

/** Count currently connected agents safely (used by dynamic tray menu). */
export function countConnectedAgents(): number {
  let count = 0
  for (const id of Object.keys(adapters) as AgentKind[]) {
    try {
      const a = adapters[id]
      if (!a.detectInstallation()) continue
      const st = a.mcpConfigStatus(undefined, undefined, expectedMcpFor(id))
      if (st.configured && !st.needsRepair) count++
    } catch {
      /* ignore individual adapter errors */
    }
  }
  return count
}

/** Remove legacy per-project MCP entries (global server remains intact). */
export function cleanupMcpConfigs(projectId: string, rootPath = ''): void {
  if (!rootPath) {
    try {
      rootPath = core.getProject(db(), projectId).rootPath
    } catch {
      /* project already gone — user-level adapters still clean legacy keys */
    }
  }
  for (const a of Object.values(adapters)) {
    try {
      a.removeMcpConfig(rootPath, projectId)
    } catch (e) {
      console.warn(`[agents] mcp cleanup failed for ${a.id}:`, e)
    }
  }
}

export interface DisconnectAgentResult {
  agentId: string
  removed: boolean
  path?: string
  detail?: string
}

/**
 * Safely disconnect a single agent by removing only the managed `agent-switch`
 * entry (and any legacy keys) while preserving all unrelated user entries.
 */
export function disconnectAgent(agentId: AgentKind): DisconnectAgentResult {
  const adapter = adapters[agentId]
  const beforeStatus = adapter.mcpConfigStatus(undefined, undefined, expectedMcpFor(agentId))
  const beforeInspected = adapter.inspectMcpConfig?.()
  const hadEntry = beforeStatus.configured || Boolean(beforeInspected?.exists)

  try {
    adapter.removeMcpConfig()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      agentId,
      removed: false,
      path: beforeStatus.path,
      detail: `断开失败：${msg}`
    }
  }

  const afterInspected = adapter.inspectMcpConfig?.()
  const afterStatus = adapter.mcpConfigStatus(undefined, undefined, expectedMcpFor(agentId))
  const stillPresent = Boolean(afterInspected?.exists) || afterStatus.configured
  const removed = hadEntry && !stillPresent

  if (removed) {
    core.logAudit(db(), {
      actorType: 'user',
      action: 'agent.mcpDisconnected',
      targetType: 'file',
      targetId: beforeStatus.path,
      details: { agent: agentId, scope: 'global' }
    })
  }

  return {
    agentId,
    removed,
    path: beforeStatus.path,
    detail: removed
      ? `已安全断开 ${adapter.displayName}（保留了其他工具配置）`
      : hadEntry
        ? `${adapter.displayName} 的配置条目仍存在，请检查文件权限后重试`
        : `${adapter.displayName} 当前未连接`
  }
}

/** ZCode, Codex, Antigravity, DeepSeek Harness and Kimi Code read root `AGENTS.md`; Claude Code reads `CLAUDE.md` (`@AGENTS.md`). */
export function planRules(projectId: string, agentId?: AgentKind): WritePlan {
  const p = core.getProject(db(), projectId)
  const file =
    agentId === 'claude-code'
      ? adapters['claude-code'].rulesFile(p.rootPath)
      : adapters.zcode.rulesFile(p.rootPath)
  return planWrite(file)
}

/**
 * Safely merge fenced project rules (`AGENTS.md` + `CLAUDE.md`) without
 * clobbering existing user content or `.bak` backups.
 */
export function applyProjectRulesSafe(projectId: string): { written: string[]; skipped: string[] } {
  const written: string[] = []
  const skipped: string[] = []

  const targets: Array<{ agent?: AgentKind }> = [{}, { agent: 'claude-code' }]
  for (const t of targets) {
    const plan = planRules(projectId, t.agent)
    if (plan.current !== null && plan.current === plan.next) {
      skipped.push(plan.target)
      continue
    }
    const res = applyWrite(plan)
    written.push(res.target)
    core.logAudit(db(), {
      projectId,
      actorType: 'user',
      action: 'agent.rulesWritten',
      targetType: 'file',
      targetId: plan.target,
      details: { agent: t.agent ?? 'shared', mode: 'safeMerge', backup: res.backupPath }
    })
  }
  return { written, skipped }
}

export function applyRules(projectId: string, expectedHash: string, agentId?: AgentKind): unknown {
  const plan = planRules(projectId, agentId)
  if (hash(plan.next) !== expectedHash) {
    throw appError('INVALID_INPUT', '规则文件在预览后发生了变化，请重新查看对比后再确认')
  }
  const res = applyWrite(plan)
  core.logAudit(db(), {
    projectId,
    actorType: 'user',
    action: 'agent.rulesWritten',
    targetType: 'file',
    targetId: plan.target,
    details: { agent: agentId ?? 'shared', backup: res.backupPath }
  })
  return res
}

export function planMcp(agentId: AgentKind, projectId?: string): WritePlan {
  const rootPath = projectId ? core.getProject(db(), projectId).rootPath : ''
  return adapters[agentId].planMcpConfig(rootPath, mcpConfigFor(agentId))
}

export function applyMcp(agentId: AgentKind, expectedHash: string, projectId?: string): unknown {
  const plan = planMcp(agentId, projectId)
  if (hash(plan.next) !== expectedHash) {
    throw appError('INVALID_INPUT', '配置文件在预览后发生了变化，请重新查看对比后再确认')
  }
  const res = applyWrite(plan)
  core.logAudit(db(), {
    projectId: projectId ?? undefined,
    actorType: 'user',
    action: 'agent.mcpConfigured',
    targetType: 'file',
    targetId: plan.target,
    details: { agent: agentId, scope: 'global', backup: res.backupPath }
  })
  return res
}

export interface ConnectAllResultItem {
  id: AgentKind
  displayName: string
  installed: boolean
  connected: boolean
  error?: string
}

/**
 * One-click connect for every installed agent: writes the global connection
 * config (preserving unrelated entries and existing `.bak` files), and safely
 * merges fenced project rules (`AGENTS.md` + `CLAUDE.md`) when `projectId` is
 * provided.
 */
export function connectAllDetectedAgents(projectId?: string): ConnectAllResultItem[] {
  const results: ConnectAllResultItem[] = []
  const rootPath = projectId ? core.getProject(db(), projectId).rootPath : ''
  let sharedRulesDone = false

  for (const [id, adapter] of Object.entries(adapters) as Array<[AgentKind, AgentAdapter]>) {
    const installed = adapter.detectInstallation()
    if (!installed) {
      results.push({ id, displayName: adapter.displayName, installed: false, connected: false })
      continue
    }
    try {
      const mcpPlan = adapter.planMcpConfig(rootPath, mcpConfigFor(id))
      const mcpRes = applyWrite(mcpPlan)
      if (projectId && rootPath) {
        if (!sharedRulesDone) {
          const sharedPlan = planRules(projectId)
          if (sharedPlan.current !== sharedPlan.next) applyWrite(sharedPlan)
          sharedRulesDone = true
        }
        if (id === 'claude-code') {
          const claudePlan = planRules(projectId, 'claude-code')
          if (claudePlan.current !== claudePlan.next) applyWrite(claudePlan)
        }
      }
      core.logAudit(db(), {
        projectId: projectId ?? undefined,
        actorType: 'user',
        action: 'agent.mcpConfigured',
        targetType: 'file',
        targetId: mcpPlan.target,
        details: { agent: id, scope: 'global', mode: 'connectAll', backup: mcpRes.backupPath }
      })
      results.push({ id, displayName: adapter.displayName, installed: true, connected: true })
    } catch (e) {
      results.push({
        id,
        displayName: adapter.displayName,
        installed: true,
        connected: false,
        error: e instanceof Error ? e.message : String(e)
      })
    }
  }
  return results
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}
