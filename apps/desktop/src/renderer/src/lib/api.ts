/**
 * Renderer-side API client: unwraps the IpcResult envelope into plain
 * values or thrown ApiFailures carrying the error code.
 */

import type { IpcResult, UserMemoryCategory } from '@agent-switch/shared'
import type {
  ContextDoc,
  DecisionRow,
  ProjectRow,
  TaskRow,
  UserMemoryRow,
  WorkBriefing
} from '@agent-switch/core'

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

async function call<T>(p: Promise<IpcResult<T>>): Promise<T> {
  const r = await p
  if (!r.ok) throw new ApiError(r.error.code, r.error.message)
  return r.data
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const A = (window as any).api

export const api = {
  projects: {
    list: () => call<ProjectRow[]>(A.projects.list()),
    create: (input: {
      name: string
      rootPath: string
      description?: string
      template?: 'default' | 'frontend' | 'backend' | 'research'
    }) => call<ProjectRow>(A.projects.create(input)),
    remove: (projectId: string) => call<{ removed: string }>(A.projects.remove(projectId))
  },
  context: {
    get: (projectId: string, type: string) => call<ContextDoc>(A.context.get(projectId, type)),
    save: (input: {
      projectId: string
      type: string
      content: string
      expectedVersion?: number
      force?: boolean
    }) => call<ContextDoc>(A.context.save(input)),
    external: (projectId: string, type: string) =>
      call<boolean>(A.context.external(projectId, type)),
    resync: (projectId: string, type: string) => call<ContextDoc>(A.context.resync(projectId, type))
  },
  tasks: {
    list: (projectId: string) => call<TaskRow[]>(A.tasks.list(projectId)),
    create: (input: { projectId: string; title: string; description?: string }) =>
      call<TaskRow>(A.tasks.create(input)),
    update: (input: {
      projectId: string
      taskId: string
      status?: string
      expectedVersion?: number
    }) => call<TaskRow>(A.tasks.update(input))
  },
  userMemory: {
    list: (opts?: { enabledOnly?: boolean; category?: UserMemoryCategory }) =>
      call<UserMemoryRow[]>(A.userMemory.list(opts)),
    save: (input: {
      id?: string
      category: UserMemoryCategory
      key?: string
      title?: string
      content: string
      enabled?: boolean
    }) => call<UserMemoryRow>(A.userMemory.save(input)),
    delete: (id: string) => call<{ deleted: boolean }>(A.userMemory.delete(id))
  },
  dialog: {
    pickDirectory: () => call<string | null>(A.dialog.pickDirectory())
  },
  clipboard: {
    write: (text: string) => call<{ ok: true }>(A.clipboard.write(text))
  },
  agents: {
    status: (projectId?: string) => call<AgentsStatus>(A.agents.status(projectId)),
    planRules: (projectId: string, agentId?: string) =>
      call<WritePlan>(A.agents.planRules(projectId, agentId)),
    applyRules: (projectId: string, expectedHash: string, agentId?: string) =>
      call<{ target: string; backupPath: string | null }>(
        A.agents.applyRules(projectId, expectedHash, agentId)
      ),
    planMcp: (agentId: string, projectId?: string) =>
      call<WritePlan>(A.agents.planMcp(agentId, projectId)),
    applyMcp: (agentId: string, expectedHash: string, projectId?: string) =>
      call<{ target: string; backupPath: string | null }>(
        A.agents.applyMcp(agentId, expectedHash, projectId)
      ),
    disconnect: (agentId: string) =>
      call<{ agentId: string; removed: boolean; path?: string; detail?: string }>(
        A.agents.disconnect(agentId)
      ),
    connectAll: (projectId?: string) => call<ConnectAllResultItem[]>(A.agents.connectAll(projectId))
  },
  decisions: {
    list: (projectId: string, opts?: { includeSuperseded?: boolean }) =>
      call<DecisionRow[]>(A.decisions.list(projectId, opts)),
    create: (input: { projectId: string; title: string; summary?: string }) =>
      call<DecisionRow>(A.decisions.create(input)),
    updateStatus: (input: { projectId: string; id: string; status: 'active' | 'superseded' }) =>
      call<DecisionRow>(A.decisions.updateStatus(input))
  },
  prefs: {
    get: () => call<PrefsResponse>(A.prefs.get()),
    save: (patch: Partial<AppPrefs>) => call<PrefsResponse>(A.prefs.save(patch))
  },
  window: {
    hideQuickRelay: () => call<boolean>(A.window.hideQuickRelay()),
    showMain: () => call<boolean>(A.window.showMain()),
    openQuickRelay: () => call<boolean>(A.window.openQuickRelay())
  },
  conv: {
    import: (
      projectId: string,
      opts: {
        force?: boolean
        matchDirs?: string[]
        titleKeywords?: string[]
        allHistory?: boolean
      } = {}
    ) =>
      call<
        | {
            zcode: { imported: number; updated: number; alreadyImported: number }
            codex: { imported: number; updated: number; alreadyImported: number }
            claudeCode: { imported: number; updated: number; alreadyImported: number }
            antigravity: { imported: number; updated: number; alreadyImported: number }
            deepseekHarness: { imported: number; updated: number; alreadyImported: number }
            kimiCode: { imported: number; updated: number; alreadyImported: number }
            found: {
              zcode: number
              codex: number
              claudeCode: number
              antigravity: number
              deepseekHarness: number
              kimiCode: number
            }
          }
        | { busy: true }
      >(A.conv.import(projectId, opts)),
    list: (
      opts?:
        | string
        | {
            projectId?: string
            agentId?: string
            sinceDays?: number
            query?: string
            limit?: number
          }
    ) => call<ConversationRow[]>(A.conv.list(opts)),
    workspaceNames: () => call<Record<string, string>>(A.conv.workspaceNames()),
    discoverWorkspaces: (limit?: number) =>
      call<DiscoveredWorkspace[]>(A.conv.discoverWorkspaces(limit)),
    syncAll: (opts: { force?: boolean; limit?: number } = {}) =>
      call<GlobalSyncResult | { busy: true }>(A.conv.syncAll(opts)),
    assignProject: (conversationId: string, projectId: string) =>
      call<ConversationRow>(A.conv.assignProject(conversationId, projectId)),
    buildResumePack: (opts: {
      conversationId: string
      projectId?: string
      targetAgent?: string
      maxMessages?: number
      includeTools?: boolean
      includeProjectContext?: boolean
    }) => call<ResumePackResult>(A.conv.buildResumePack(opts)),
    createHandoff: (opts: { conversationId: string; projectId: string; toAgent?: string }) =>
      call<HandoffRow>(A.conv.createHandoff(opts)),
    briefing: (projectId: string) => call<WorkBriefing>(A.conv.briefing(projectId)),
    quickRelay: (opts: {
      projectId?: string
      conversationId?: string
      targetAgent?: string
      copyToClipboard?: boolean
    }) => call<QuickRelayResult>(A.conv.quickRelay(opts)),
    messages: (conversationId: string) => call<MessageRow[]>(A.conv.messages(conversationId)),
    search: (q: {
      query: string
      projectId?: string
      agentId?: string
      sinceDays?: number
      limit?: number
      dedupeByConversation?: boolean
    }) => call<SearchHit[]>(A.conv.search(q)),
    /** Subscribe to live import progress (manual + background). Returns unsubscribe. */
    onProgress: (cb: (p: ConvProgress) => void): (() => void) => A.conv.onProgress(cb)
  },
  files: {
    events: (projectId: string) => call<FileEventRow[]>(A.files.events(projectId)),
    git: (rootPath: string) => call<GitStatus>(A.files.git(rootPath))
  },
  data: {
    backup: () => call<{ file: string }>(A.data.backup()),
    listBackups: () => call<BackupItem[]>(A.data.listBackups()),
    restore: (name: string) => call<{ restoredFrom: string }>(A.data.restore(name)),
    deleteBackup: (name: string) => call<{ deleted: string }>(A.data.deleteBackup(name)),
    openBackupDir: () => call<{ opened: boolean; dir: string }>(A.data.openBackupDir())
  },
  handoffs: {
    latest: (projectId: string) => call<HandoffRow | null>(A.handoffs.latest(projectId))
  },
  doctor: {
    run: () => call<DoctorFinding[]>(A.doctor.run()),
    fix: (input?: { checkId?: string; agentId?: string }) =>
      call<DoctorFixResult>(A.doctor.fix(input))
  },
  update: {
    check: () => call<UpdateState>(A.update.check()),
    download: () => call<UpdateState>(A.update.download()),
    dismiss: () => call<UpdateState>(A.update.dismiss()),
    state: () => call<UpdateState>(A.update.state()),
    install: () => call<{ installing: boolean }>(A.update.install()),
    openRelease: (version: string) => call<boolean>(A.update.openRelease(version)),
    onStateChanged: (cb: (state: UpdateState) => void): (() => void) => {
      if (typeof A.update?.onStateChanged !== 'function') return () => {}
      return A.update.onStateChanged(cb)
    }
  },
  appInfo: A.appInfo as { isE2E: boolean; version?: string }
}

export type { UserMemoryCategory, UserMemoryRow }

export interface DiscoveredWorkspace {
  path: string
  name: string
  count: number
  lastUpdatedAt: string | null
}

export interface BackupItem {
  name: string
  file: string
  sizeBytes: number
  mtimeMs: number
}

export interface HandoffRow {
  id: string
  projectId: string
  fromAgentId: string | null
  toAgentId: string | null
  summary: string
  completedTasksJson: string | null
  nextStepsJson: string | null
  createdAt: string
}

export interface DoctorFinding {
  id?: string
  group: string
  name: string
  status: 'ok' | 'warn' | 'fail'
  detail?: string
  fixable?: boolean
  agentId?: string
  fixLabel?: string
}

export interface DoctorFixResult {
  fixed: boolean
  message: string
  findings: DoctorFinding[]
}

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'up-to-date'; version: string }
  | { phase: 'available'; version: string; releaseUrl: string | null }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'downloaded'; version: string }
  | { phase: 'error'; message: string }

export interface ConvProgress {
  phase?: 'done'
  agent?: string
  done?: number
  total?: number
  title?: string
  projectName?: string
}

export interface GlobalSyncResult {
  imported: number
  updated: number
  skipped: number
  throttled: boolean
  errors: number
}

export interface ResumePackResult {
  markdown: string
  charCount: number
  includedMessages: number
  totalMessages: number
  conversationTitle: string
  agentId: string
  projectName: string | null
  targetAgent?: string | null
}

export interface ConversationRow {
  id: string
  projectId: string
  agentId: string
  externalId: string | null
  title: string | null
  sourcePath: string | null
  cwd: string | null
  startedAt: string | null
  updatedAt: string | null
  importedAt: string
  messageCount: number
}

export interface MessageRow {
  id: string
  role: string
  content: string | null
  sequence: number
  timestamp: string | null
}

export interface SearchHit {
  snippet: string
  role: string
  timestamp: string | null
  conversationId: string
  conversationTitle: string | null
  externalId: string | null
  agentId: string
  projectId: string
  sourcePath: string | null
  cwd: string | null
  updatedAt: string | null
}

export interface FileEventRow {
  id: string
  relativePath: string
  eventType: string
  agentId: string | null
  timestamp: string
}

export interface GitStatus {
  isRepo: boolean
  branch: string | null
  clean: boolean
  changedFiles: string[]
  recentCommits: Array<{ hash: string; author: string; date: string; subject: string }>
}

export interface WritePlan {
  target: string
  current: string | null
  next: string
  backupPath: string | null
  preview: { added: number; removed: number }
}

export interface AppPrefs {
  theme: 'light' | 'dark' | 'system'
  minimizeToTray: boolean
  launchAtLogin?: boolean
  quickRelayShortcut: string
}

export interface PrefsResponse extends AppPrefs {
  shortcutRegistered?: boolean
  shortcutConflict?: string | null
}

export interface ConnectAllResultItem {
  id: string
  displayName: string
  installed: boolean
  connected: boolean
  error?: string
}

export interface QuickRelayResult {
  markdown: string
  title: string
  sourceLabel: string
  charCount: number
  targetAgent?: string | null
  copied?: boolean
  conversationId?: string | null
}

export interface AgentsStatus {
  project: { id: string; name: string; rootPath: string } | null
  agents: Array<{
    id: string
    displayName: string
    installed: boolean
    rulesPath: string
    rulesWritten: boolean
    mcp: {
      configured: boolean
      path: string
      shadowed: boolean
      shadowedBy?: string
      needsRepair?: boolean
      detail?: string
    }
  }>
}
