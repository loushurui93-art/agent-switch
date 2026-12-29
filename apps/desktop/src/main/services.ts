/**
 * Application services in the main process: database bootstrap + the IPC
 * surface. Every handler validates its input with Zod and returns the
 * uniform IpcResult envelope; AppError codes pass through unchanged
 * (guide §15.1, §24.2).
 */

import { app, dialog, ipcMain } from 'electron'
import { join } from 'path'
import { createDatabase, type Db } from '@agent-switch/database'
import { sanitizeStoredCodexConversations } from '@agent-switch/conversation'
import * as core from '@agent-switch/core'
import {
  AgentActionSchema,
  appError,
  ContextGetSchema,
  ContextSaveSchema,
  ConversationAssignSchema,
  ConversationImportSchema,
  ConversationListSchema,
  ConversationMessagesSchema,
  ConversationResumePackSchema,
  ConversationSearchSchema,
  ConversationSyncAllSchema,
  ConversationToHandoffSchema,
  DecisionCreateSchema,
  McpPlanSchema,
  OptionalProjectIdSchema,
  PrefsSaveSchema,
  ProjectCreateSchema,
  ProjectIdSchema,
  QuickRelaySchema,
  RulesApplySchema,
  RulesPlanSchema,
  TaskCreateSchema,
  TaskUpdateSchema,
  type IpcResult
} from '@agent-switch/shared'
import {
  agentsStatus,
  applyMcp,
  applyRules,
  cleanupMcpConfigs,
  connectAllDetectedAgents,
  planMcp,
  planRules
} from './agents'
import * as conversationsMod from './conversations'
import * as filesMod from './files'
import { restartMonitors } from './files'
import { runDoctor } from './doctor'
import { loadPrefs, savePrefs } from './prefs'
import { migrateLegacyUserData } from './migrate'
import { applyRuntimePrefs, hideQuickRelayWindow, showMainWindow } from './index'

let handle: Db | null = null

export function db(): Db {
  if (!handle) throw appError('DATABASE_ERROR', 'database not initialised')
  return handle
}

export function initServices(): void {
  const userDataDir = app.getPath('userData')
  if (!process.env.AGENT_SWITCH_E2E_DIR) {
    try {
      const m = migrateLegacyUserData(userDataDir, app.getPath('appData'))
      if (m.migratedDb || m.migratedPrefs || m.migratedBackups > 0) {
        console.log('[main] migrated legacy userData:', m)
      }
    } catch (e) {
      console.warn('[main] legacy userData migration skipped:', e)
    }
  }
  const path = join(userDataDir, 'agent-switch.db')
  handle = createDatabase(path)
  try {
    const res = sanitizeStoredCodexConversations(handle)
    if (
      res.cleanedMessages > 0 ||
      res.deletedMessages > 0 ||
      res.updatedTitles > 0 ||
      res.deletedConversations > 0
    ) {
      console.log('[main] sanitized stored codex conversations:', res)
    }
  } catch (e) {
    console.warn('[main] codex sanitization skipped:', e)
  }
}

export function closeServices(): void {
  handle?.close()
  handle = null
}

/** Swap in a new database handle (used by backup restore). */
export function setHandle(next: Db): void {
  handle = next
}

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

function err(e: unknown): IpcResult<never> {
  if (e && typeof e === 'object' && 'code' in e && 'message' in e) {
    const ae = e as { code: string; message: string }
    return { ok: false, error: { code: ae.code, message: ae.message } }
  }
  return { ok: false, error: { code: 'INTERNAL', message: String(e) } }
}

/** Wrap a handler: Zod-validate the input, envelope the result. */
function on<S>(
  channel: string,
  schema: { parse: (x: unknown) => S },
  fn: (input: S) => unknown | Promise<unknown>
): void {
  ipcMain.handle(channel, async (_event, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = schema.parse(raw)
      return ok((await fn(input)) as never)
    } catch (e) {
      if (e instanceof Error && e.name === 'ZodError') {
        return err(appError('INVALID_INPUT', e.message))
      }
      return err(e)
    }
  })
}

const Passthrough = { parse: (x: unknown) => (x ?? {}) as Record<string, never> }

export function registerIpc(): void {
  on('projects:list', Passthrough, () => core.listProjects(db()))
  on('projects:create', ProjectCreateSchema, (input) => {
    const p = core.createProject(db(), input)
    void restartMonitors(db)
    // first auto-import for the new project (cheap scan; slight delay so the
    // UI renders first — a cold codex scan can take a few seconds)
    setTimeout(() => {
      try {
        void conversationsMod.importForProject(db(), p.id, { force: false })
      } catch (e) {
        console.warn('[main] post-create import failed:', e)
      }
    }, 1200)
    return p
  })
  on('projects:remove', ProjectIdSchema, (input) => {
    const rootPath = core.getProject(db(), input.projectId).rootPath
    core.removeProject(db(), input.projectId)
    cleanupMcpConfigs(input.projectId, rootPath)
    void restartMonitors(db)
    return { removed: input.projectId }
  })

  on('dialog:pickDirectory', Passthrough, async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  on('context:get', ContextGetSchema, (input) =>
    core.readContext(db(), input.projectId, input.type)
  )
  on('context:save', ContextSaveSchema, (input) => core.saveContext(db(), input))
  on('context:external', ContextGetSchema, (input) =>
    core.hasExternalChange(db(), input.projectId, input.type)
  )
  on('context:resync', ContextGetSchema, (input) =>
    core.resyncContext(db(), input.projectId, input.type)
  )

  on('tasks:list', ProjectIdSchema, (input) => core.listTasks(db(), input.projectId))
  on('tasks:create', TaskCreateSchema, (input) => core.createTask(db(), input))
  on('tasks:update', TaskUpdateSchema, (input) => core.updateTask(db(), input))

  on('agents:status', OptionalProjectIdSchema, (input) => agentsStatus(input.projectId))
  on('agents:planRules', RulesPlanSchema, (input) => planRules(input.projectId, input.agentId))
  on('agents:applyRules', RulesApplySchema, (input) =>
    applyRules(input.projectId, input.expectedHash, input.agentId)
  )
  on('agents:planMcp', McpPlanSchema, (input) => planMcp(input.agentId, input.projectId))
  on('agents:applyMcp', AgentActionSchema, (input) =>
    applyMcp(input.agentId, input.expectedHash, input.projectId)
  )
  on('agents:connectAll', OptionalProjectIdSchema, (input) =>
    connectAllDetectedAgents(input.projectId)
  )

  on('decisions:list', ProjectIdSchema, (input) => core.listDecisions(db(), input.projectId))
  on('decisions:create', DecisionCreateSchema, (input) =>
    core.recordDecision(db(), {
      projectId: input.projectId,
      title: input.title,
      summary: input.summary,
      actor: { type: 'user' }
    })
  )

  on('conv:briefing', ProjectIdSchema, (input) =>
    conversationsMod.getProjectBriefing(db(), input.projectId)
  )
  on('conv:quickRelay', QuickRelaySchema, (input) => conversationsMod.buildQuickRelay(db(), input))

  on('prefs:get', Passthrough, () => loadPrefs())
  on('prefs:save', PrefsSaveSchema, (input) => {
    const next = savePrefs(input)
    applyRuntimePrefs(next)
    return next
  })

  on('window:hideQuickRelay', Passthrough, () => {
    hideQuickRelayWindow()
    return true
  })
  on('window:showMain', Passthrough, () => {
    hideQuickRelayWindow()
    showMainWindow()
    return true
  })

  on('conv:import', ConversationImportSchema, (input) =>
    conversationsMod.importForProject(db(), input.projectId, {
      force: input.force,
      matchDirs: input.matchDirs,
      titleKeywords: input.titleKeywords,
      allHistory: input.allHistory
    })
  )
  on('conv:list', ConversationListSchema, (input) => conversationsMod.listRecent(db(), input))
  on('conv:workspaceNames', Passthrough, () => conversationsMod.workspaceNames())
  on('conv:syncAll', ConversationSyncAllSchema, (input) =>
    conversationsMod.syncAllGlobal(db(), input)
  )
  on('conv:assignProject', ConversationAssignSchema, (input) =>
    conversationsMod.assignProject(db(), input.conversationId, input.projectId)
  )
  on('conv:buildResumePack', ConversationResumePackSchema, (input) =>
    conversationsMod.buildResumePack(db(), input)
  )
  on('conv:createHandoff', ConversationToHandoffSchema, (input) =>
    conversationsMod.createHandoffFromConv(db(), input)
  )
  on('conv:messages', ConversationMessagesSchema, (input) =>
    conversationsMod.messagesOf(db(), input.conversationId)
  )
  on('conv:search', ConversationSearchSchema, (input) => conversationsMod.search(db(), input))
  on('files:events', ProjectIdSchema, (input) => filesMod.fileEvents(db(), input.projectId))
  on('files:git', Passthrough, async (input: { rootPath?: string }) => {
    if (!input?.rootPath) throw appError('INVALID_INPUT', 'rootPath required')
    return filesMod.gitStatus(String(input.rootPath))
  })

  on('handoffs:latest', ProjectIdSchema, (input) => core.getLatestHandoff(db(), input.projectId))
  on('doctor:run', Passthrough, async () => runDoctor())
}
