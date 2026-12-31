import { beforeEach, describe, expect, it } from 'vitest'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDatabase, type Db } from '@agent-switch/database'
import { GLOBAL_PROJECT_ID } from '@agent-switch/shared'
import {
  createProject,
  removeProject,
  listProjects,
  resolveProjectByPath,
  saveContext,
  readContext,
  hasExternalChange,
  resyncContext,
  createTask,
  updateTask,
  listTasks,
  createRichHandoff,
  buildWorkBriefing,
  recordDecision,
  listDecisions,
  updateDecisionStatus,
  saveUserMemory,
  listUserMemories,
  deleteUserMemory,
  formatUserMemoryMarkdown,
  reportFileChange,
  MAX_HASH_BYTES,
  resolveWithin,
  APP_DIR_NAME
} from '../src'

let db: Db
let root: string

beforeEach(() => {
  db?.close()
  db = createDatabase(':memory:')
  root = mkdtempSync(join(tmpdir(), 'cas-core-'))
})

describe('projects', () => {
  it('scaffolds .agent-switch and indexes the four context docs', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const manifest = JSON.parse(
      readFileSync(join(root, APP_DIR_NAME, 'manifest.json'), 'utf8')
    )
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.projectId).toBe(id)
    for (const f of [
      'context/overview.md',
      'context/architecture.md',
      'context/development-state.md',
      'context/rules.md',
      'tasks/tasks.json'
    ]) {
      expect(existsSync(join(root, APP_DIR_NAME, f)), f).toBe(true)
    }
  })

  it('re-importing adopts existing files instead of overwriting', () => {
    createProject(db, { name: 'first', rootPath: root })
    const doc = join(root, APP_DIR_NAME, 'context/overview.md')
    writeFileSync(doc, '# my own overview\n')
    const p2 = createProject(db, { name: 'second', rootPath: root }).id
    expect(readFileSync(doc, 'utf8')).toBe('# my own overview\n')
    // and the index adopted the on-disk body
    expect(readContext(db, p2, 'overview').content).toBe('# my own overview\n')
  })

  it('removing a project un-manages it, cleans orphans, and keeps files on disk', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    db.run(
      'INSERT INTO conversations (id, project_id, agent_id, title, imported_at) VALUES (?, ?, ?, ?, ?)',
      ['c_orphan', id, 'codex', 'Orphaned chat', '2026-12-20T00:00:00.000Z']
    )
    db.run(
      'INSERT INTO file_events (id, project_id, relative_path, event_type, timestamp) VALUES (?, ?, ?, ?, ?)',
      ['fe_1', id, 'src/a.ts', 'change', '2026-12-20T00:00:00.000Z']
    )
    db.run(
      'INSERT INTO sync_states (id, project_id, kind, updated_at) VALUES (?, ?, ?, ?)',
      ['ss_1', id, 'conv', '2026-12-20T00:00:00.000Z']
    )
    removeProject(db, id)
    expect(listProjects(db)).toHaveLength(0)
    expect(existsSync(join(root, APP_DIR_NAME, 'manifest.json'))).toBe(true)
    const conv = db.get<{ projectId: string }>(
      'SELECT project_id AS "projectId" FROM conversations WHERE id = ?',
      ['c_orphan']
    )
    expect(conv?.projectId).toBe(GLOBAL_PROJECT_ID)
    expect(db.all('SELECT id FROM file_events WHERE project_id = ?', [id])).toHaveLength(0)
    expect(db.all('SELECT id FROM sync_states WHERE project_id = ?', [id])).toHaveLength(0)
  })

  it('rejects a root path that is not a directory', () => {
    expect(() =>
      createProject(db, { name: 'x', rootPath: join(root, 'nope') })
    ).toThrow(/not a directory/)
  })

  it('resolves managed projects by exact path, subdir, and rejects unregistered paths', () => {
    const parent = mkdtempSync(join(tmpdir(), 'cas-resolve-'))
    const nested = join(parent, 'packages', 'sub')
    mkdirSync(nested, { recursive: true })
    const pParent = createProject(db, { name: 'parent', rootPath: parent })
    const pNested = createProject(db, { name: 'nested', rootPath: nested })

    expect(resolveProjectByPath(db, parent)?.id).toBe(pParent.id)
    expect(resolveProjectByPath(db, join(parent, 'src'))?.id).toBe(pParent.id)
    // Longest matching project wins for nested repos
    expect(resolveProjectByPath(db, join(nested, 'index.ts'))?.id).toBe(pNested.id)
    expect(resolveProjectByPath(db, join(tmpdir(), 'unregistered-xyz-123'))).toBeNull()
  })

  it('adopts legacy .agent-sync projects seamlessly on disk', () => {
    const legacyRoot = mkdtempSync(join(tmpdir(), 'as-legacy-'))
    const legacyCtx = join(legacyRoot, '.agent-sync', 'context')
    mkdirSync(legacyCtx, { recursive: true })
    writeFileSync(join(legacyCtx, 'overview.md'), '# Legacy Project\n', 'utf8')
    const p = createProject(db, { name: 'legacy', rootPath: legacyRoot })
    expect(readContext(db, p.id, 'overview').content).toBe('# Legacy Project\n')
    expect(existsSync(join(legacyRoot, '.agent-sync', 'manifest.json'))).toBe(true)
    expect(existsSync(join(legacyRoot, '.agent-switch'))).toBe(false)
    // Saving updates the adopted legacy file directly
    saveContext(db, { projectId: p.id, type: 'overview', content: '# Updated Legacy\n' })
    expect(readFileSync(join(legacyCtx, 'overview.md'), 'utf8')).toBe('# Updated Legacy\n')
    // resolveProjectByPath discovers legacy manifest.json
    const nested = join(legacyRoot, 'src')
    mkdirSync(nested, { recursive: true })
    expect(resolveProjectByPath(db, nested)?.id).toBe(p.id)
  })
})

describe('context', () => {
  it('round-trips a save with version bump and agent attribution', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const saved = saveContext(db, {
      projectId: id,
      type: 'overview',
      content: '# updated',
      actor: { type: 'agent', id: 'codex' }
    })
    expect(saved.version).toBe(2)
    expect(readContext(db, id, 'overview').content).toBe('# updated')
    const audit = db.get<{ actorType: string; actorId: string | null }>(
      'SELECT actor_type AS "actorType", actor_id AS "actorId" FROM audit_logs ORDER BY created_at DESC LIMIT 1'
    )
    expect(audit?.actorType).toBe('agent')
    expect(audit?.actorId).toBe('codex')
  })

  it('detects external edits and refuses to clobber them', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const doc = join(root, APP_DIR_NAME, 'context/overview.md')
    writeFileSync(doc, '# externally edited\n')
    expect(hasExternalChange(db, id, 'overview')).toBe(true)
    expect(() =>
      saveContext(db, { projectId: id, type: 'overview', content: '# mine' })
    ).toThrow(/modified outside/)
    // explicit resync adopts the external body
    const after = resyncContext(db, id, 'overview')
    expect(after.content).toBe('# externally edited\n')
    expect(hasExternalChange(db, id, 'overview')).toBe(false)
  })

  it('honours expectedVersion for optimistic locking', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    expect(() =>
      saveContext(db, {
        projectId: id,
        type: 'overview',
        content: 'x',
        expectedVersion: 99
      })
    ).toThrow(/expected/)
  })
})

describe('tasks', () => {
  it('creates, updates and enforces optimistic locking', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const t = createTask(db, { projectId: id, title: 'do it' })
    expect(t.status).toBe('todo')
    expect(t.version).toBe(1)

    const next = updateTask(db, {
      projectId: id,
      taskId: t.id,
      status: 'in_progress',
      expectedVersion: 1
    })
    expect(next.version).toBe(2)

    expect(() =>
      updateTask(db, {
        projectId: id,
        taskId: t.id,
        status: 'done',
        expectedVersion: 1 // stale
      })
    ).toThrow(/expected/)

    expect(listTasks(db, id)).toHaveLength(1)
  })

  it('rejects an invalid status', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const t = createTask(db, { projectId: id, title: 't' })
    expect(() =>
      updateTask(db, {
        projectId: id,
        taskId: t.id,
        // @ts-expect-error runtime check exercise
        status: 'banana'
      })
    ).toThrow(/invalid status/)
  })
})

describe('rich handoff & work briefing', () => {
  it('createRichHandoff records explicit fields and latest source conversation', async () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    db.run(
      'INSERT INTO conversations (id, project_id, agent_id, title, started_at, updated_at, imported_at) ' +
        "VALUES ('conv_1', ?, 'codex', 'Auth refactor', '2026-12-20T10:00:00.000Z', '2026-12-20T10:05:00.000Z', '2026-12-20T10:05:00.000Z')",
      [id]
    )

    const h = await createRichHandoff(db, {
      projectId: id,
      fromAgent: 'codex',
      toAgent: 'zcode',
      summary: 'Refactored login flow',
      completedTasks: ['token refresh'],
      nextSteps: ['add e2e test'],
      openQuestions: ['Keep cookie fallback?'],
      verificationStatus: 'unit tests passed',
      focusFiles: ['src/auth.ts'],
      gitBranch: 'feat/auth',
      gitHeadSha: 'abc1234',
      dirtyFiles: ['src/auth.ts']
    })

    expect(h.gitBranch).toBe('feat/auth')
    expect(h.gitHeadSha).toBe('abc1234')
    expect(JSON.parse(h.dirtyFilesJson ?? '[]')).toEqual(['src/auth.ts'])
    expect(JSON.parse(h.openQuestionsJson ?? '[]')).toEqual(['Keep cookie fallback?'])
    expect(h.verificationStatus).toBe('unit tests passed')
    expect(h.sourceConversationId).toBe('conv_1')
  })

  it('buildWorkBriefing emits passive fallback when no handoff exists or chat is newer', async () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    db.run(
      'INSERT INTO conversations (id, project_id, agent_id, title, started_at, updated_at, imported_at) ' +
        "VALUES ('conv_late', ?, 'antigravity', 'UI polish', '2026-12-29T10:00:00.000Z', '2026-12-29T12:00:00.000Z', '2026-12-29T12:00:00.000Z')",
      [id]
    )
    db.run(
      'INSERT INTO messages (id, conversation_id, role, content, sequence, timestamp) ' +
        "VALUES ('m1', 'conv_late', 'user', 'Make the sidebar simpler', 0, '2026-12-29T11:59:00.000Z')"
    )
    db.run(
      'INSERT INTO messages (id, conversation_id, role, content, sequence, timestamp) ' +
        "VALUES ('m2', 'conv_late', 'assistant', 'Done! Reduced sidebar to 3 items.', 1, '2026-12-29T12:00:00.000Z')"
    )

    const b1 = await buildWorkBriefing(db, {
      projectId: id,
      gitStatus: {
        isRepo: true,
        branch: 'main',
        headSha: 'deadbeef',
        clean: false,
        changedFiles: ['src/App.tsx'],
        recentCommits: []
      }
    })
    expect(b1.handoff).toBeNull()
    expect(b1.fallbackHandoff?.reason).toBe('no_handoff')
    expect(b1.fallbackHandoff?.sourceAgentId).toBe('antigravity')
    expect(b1.fallbackHandoff?.recentExcerpts).toHaveLength(2)
    expect(b1.briefingMarkdown).toContain('自动接力快照')
    expect(b1.briefingMarkdown).toContain('search_conversations / get_conversation')

    // Adding an explicit handoff dated earlier than the latest chat triggers conversation_newer
    await createRichHandoff(db, {
      projectId: id,
      fromAgent: 'codex',
      summary: 'Old handoff',
      gitBranch: 'main',
      gitHeadSha: 'deadbeef',
      dirtyFiles: []
    })
    db.run("UPDATE handoffs SET created_at = '2026-12-29T08:00:00.000Z' WHERE project_id = ?", [id])
    const b2 = await buildWorkBriefing(db, {
      projectId: id,
      gitStatus: {
        isRepo: true,
        branch: 'main',
        headSha: 'deadbeef',
        clean: true,
        changedFiles: [],
        recentCommits: []
      }
    })
    expect(b2.fallbackHandoff?.reason).toBe('conversation_newer')
    expect(b2.briefingMarkdown).toContain('较早的正式交接摘要')
  })

  it('buildWorkBriefing includes custom rules, architecture, and todo tasks while skipping blank templates', async () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    saveContext(db, { projectId: id, type: 'rules', content: '# Rules\n\n一律使用中文注释。' })
    saveContext(db, {
      projectId: id,
      type: 'architecture',
      content: '# Arch\n\n核心逻辑位于 packages/core。'
    })
    createTask(db, { projectId: id, title: '补全导出脚本' })

    const b = await buildWorkBriefing(db, {
      projectId: id,
      gitStatus: {
        isRepo: false,
        branch: null,
        headSha: null,
        clean: true,
        changedFiles: [],
        recentCommits: []
      }
    })
    expect(b.briefingMarkdown).toContain('编写习惯与必须遵守的规矩')
    expect(b.briefingMarkdown).toContain('一律使用中文注释。')
    expect(b.briefingMarkdown).toContain('项目结构说明')
    expect(b.briefingMarkdown).toContain('核心逻辑位于 packages/core。')
    expect(b.briefingMarkdown).toContain('[todo] 补全导出脚本')
    // Untouched overview/development-state templates are omitted from briefingMarkdown
    expect(b.briefingMarkdown).not.toContain('## 项目简介')
    expect(b.briefingMarkdown).not.toContain('## 当前进度')
  })
})

describe('user memory', () => {
  it('supports CRUD, filtering and markdown formatting', () => {
    const m1 = saveUserMemory(db, {
      category: 'coding',
      title: '注释',
      content: '核心逻辑使用简明注释',
      sortOrder: 1
    })
    const m2 = saveUserMemory(db, {
      category: 'communication',
      content: '回答保持简洁',
      enabled: false
    })
    expect(m1.enabled).toBe(true)
    expect(m2.enabled).toBe(false)

    const updated = saveUserMemory(db, {
      id: m1.id,
      category: 'coding',
      title: '注释风格',
      content: '使用中文简明注释'
    })
    expect(updated.id).toBe(m1.id)
    expect(updated.createdAt).toBe(m1.createdAt)
    expect(updated.enabled).toBe(true)

    expect(listUserMemories(db)).toHaveLength(2)
    expect(listUserMemories(db, { enabledOnly: true })).toHaveLength(1)
    expect(listUserMemories(db, { category: 'coding' })).toHaveLength(1)

    const md = formatUserMemoryMarkdown(listUserMemories(db))
    expect(md).toContain('### 编码规范')
    expect(md).toContain('**注释风格**：使用中文简明注释')
    expect(md).not.toContain('回答保持简洁')

    expect(deleteUserMemory(db, m2.id)).toBe(true)
    expect(deleteUserMemory(db, m2.id)).toBe(false)
  })
})

describe('decisions', () => {
  it('prevents same-day slug collision and manages active/superseded lifecycle', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const d1 = recordDecision(db, {
      projectId: id,
      title: 'Use SQLite',
      summary: 'First choice'
    })
    const d2 = recordDecision(db, {
      projectId: id,
      title: 'Use SQLite',
      summary: 'Second choice'
    })
    expect(d1.status).toBe('active')
    expect(d1.relativePath).not.toBe(d2.relativePath)
    expect(existsSync(join(root, d1.relativePath!))).toBe(true)
    expect(existsSync(join(root, d2.relativePath!))).toBe(true)

    const superseded = updateDecisionStatus(db, id, d1.id, 'superseded')
    expect(superseded.status).toBe('superseded')
    expect(listDecisions(db, id)).toHaveLength(1)
    expect(listDecisions(db, id)[0].id).toBe(d2.id)
    expect(listDecisions(db, id, { includeSuperseded: true })).toHaveLength(2)
  })
})

describe('briefing with memory & targetAgent', () => {
  it('injects enabled user memories, targetAgent, and excludes superseded decisions', async () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    saveUserMemory(db, {
      category: 'tools',
      title: 'Package manager',
      content: 'Use pnpm'
    })
    saveUserMemory(db, {
      category: 'other',
      content: 'Disabled preference',
      enabled: false
    })
    const oldDec = recordDecision(db, { projectId: id, title: 'Old Decision' })
    recordDecision(db, { projectId: id, title: 'Active Decision' })
    updateDecisionStatus(db, id, oldDec.id, 'superseded')

    const b = await buildWorkBriefing(db, {
      projectId: id,
      targetAgent: 'claude-code',
      gitStatus: {
        isRepo: false,
        branch: null,
        headSha: null,
        clean: true,
        changedFiles: [],
        recentCommits: []
      }
    })
    expect(b.targetAgent).toBe('claude-code')
    expect(b.userMemories).toHaveLength(1)
    expect(b.briefingMarkdown).toContain('目标工具')
    expect(b.briefingMarkdown).toContain('claude-code')
    expect(b.briefingMarkdown).toContain('个人全局偏好（跨项目记忆）')
    expect(b.briefingMarkdown).toContain('Use pnpm')
    expect(b.briefingMarkdown).not.toContain('Disabled preference')
    expect(b.briefingMarkdown).toContain('Active Decision')
    expect(b.briefingMarkdown).not.toContain('Old Decision')
  })
})

describe('reportFileChange', () => {
  it('hashes small regular files and skips missing, directory, and oversized files', () => {
    const id = createProject(db, { name: 'demo', rootPath: root }).id
    const small = join(root, 'small.txt')
    writeFileSync(small, 'hello')
    const evSmall = reportFileChange(db, {
      projectId: id,
      relativePath: 'small.txt',
      eventType: 'change'
    })
    expect(evSmall.contentHash).toMatch(/^[0-9a-f]{64}$/)

    const evMissing = reportFileChange(db, {
      projectId: id,
      relativePath: 'missing.txt',
      eventType: 'change'
    })
    expect(evMissing.contentHash).toBeNull()

    const sub = join(root, 'subdir')
    mkdirSync(sub)
    const evDir = reportFileChange(db, {
      projectId: id,
      relativePath: 'subdir',
      eventType: 'add'
    })
    expect(evDir.contentHash).toBeNull()

    const huge = join(root, 'huge.bin')
    closeSync(openSync(huge, 'w'))
    truncateSync(huge, MAX_HASH_BYTES + 1)
    const evHuge = reportFileChange(db, {
      projectId: id,
      relativePath: 'huge.bin',
      eventType: 'add'
    })
    expect(evHuge.contentHash).toBeNull()
  })
})

describe('path safety', () => {
  it('rejects traversal and sibling-prefix escapes outside the project root', () => {
    expect(() => resolveWithin(root, '../escape.txt')).toThrow(/escapes/)
    expect(() => resolveWithin(root, '..')).toThrow(/escapes/)
    expect(() => resolveWithin(root, 'a/../../escape')).toThrow(/escapes/)
    expect(() => resolveWithin(root, `${root}-evil/secret.txt`)).toThrow(/escapes/)
    expect(() => resolveWithin(root, resolve(tmpdir(), 'outside.txt'))).toThrow(/escapes/)
    expect(resolveWithin(root, '.')).toBe(resolve(root))
    expect(resolveWithin(root, '')).toBe(resolve(root))
    expect(resolveWithin(root, '..notes.md')).toBe(join(root, '..notes.md'))
    expect(resolveWithin(root, 'nested/file.md')).toBe(join(root, 'nested', 'file.md'))
    if (process.platform === 'win32') {
      expect(resolveWithin(root.toLowerCase(), 'nested\\file.md').toLowerCase()).toBe(
        join(root, 'nested', 'file.md').toLowerCase()
      )
      const otherDrive = root[0]?.toUpperCase() === 'C' ? 'D:\\other.txt' : 'C:\\other.txt'
      expect(() => resolveWithin(root, otherDrive)).toThrow(/escapes/)
    }
  })
})
