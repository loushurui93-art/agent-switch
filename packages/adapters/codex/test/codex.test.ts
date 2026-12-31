import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_START_MARKER, applyWrite, hasManagedRules } from '@agent-switch/adapter-common'
import {
  createCodexAdapter,
  hasSection,
  parseTomlTableHeader,
  removeSection,
  replaceOrAppendSection
} from '../src'

let chome: string
let root: string
const originalCodexHome = process.env.CODEX_HOME

beforeEach(() => {
  chome = mkdtempSync(join(tmpdir(), 'cas-chome-'))
  root = mkdtempSync(join(tmpdir(), 'cas-proj-'))
  delete process.env.CODEX_HOME
})

afterEach(() => {
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = originalCodexHome
})

const CFG = {
  dbPath: 'C:/data/cas.db',
  agentId: 'codex',
  serverEntry: 'C:/srv/dist/start.js',
  nodePath: 'C:/node/node.exe'
}
const GLOBAL_SECTION = '[mcp_servers.agent-switch]'
const LEGACY_PID = '2363e5c4-a254-4888-ba88-1e7abe25b3cb'

describe('codex adapter', () => {
  it('detects installation by .codex home and respects CODEX_HOME', () => {
    const a = createCodexAdapter({ home: chome })
    expect(a.detectInstallation()).toBe(true)
    expect(createCodexAdapter({ home: join(chome, 'missing') }).detectInstallation()).toBe(false)

    const envHome = mkdtempSync(join(tmpdir(), 'cas-codexenv-'))
    process.env.CODEX_HOME = envHome
    const envAdapter = createCodexAdapter()
    expect(envAdapter.detectInstallation()).toBe(true)
    expect(envAdapter.mcpConfigStatus(root).path).toBe(join(envHome, 'config.toml'))
    applyWrite(envAdapter.planMcpConfig(root, CFG))
    expect(envAdapter.mcpConfigStatus(root).configured).toBe(true)
  })

  it('appends a single global section, preserving everything else', () => {
    mkdirSync(chome, { recursive: true })
    const original =
      '# user comment\nmodel = "gpt-5.2"\n\n[mcp_servers.node_repl]\ncommand = "node"\nargs = ["x"]\n'
    writeFileSync(join(chome, 'config.toml'), original, 'utf8')

    const a = createCodexAdapter({ home: chome })
    applyWrite(a.planMcpConfig(root, CFG))

    const saved = readFileSync(join(chome, 'config.toml'), 'utf8')
    expect(saved).toContain('# user comment')
    expect(saved).toContain('model = "gpt-5.2"')
    expect(saved).toContain('[mcp_servers.node_repl]')
    expect(saved).toContain(GLOBAL_SECTION)
    expect(saved).toContain(`AGENT_SWITCH_DB_PATH = "${CFG.dbPath}"`)
    expect(saved).not.toContain('AGENT_SWITCH_PROJECT_ID')
    expect(a.mcpConfigStatus(root).configured).toBe(true)

    const inspected = a.inspectMcpConfig?.()
    expect(inspected?.valid).toBe(true)
    expect(inspected?.command).toBe(CFG.nodePath)
    expect(inspected?.args).toEqual([CFG.serverEntry])
    expect(inspected?.env?.AGENT_SWITCH_DB_PATH).toBe(CFG.dbPath)

    // Idempotent second plan matches current
    const plan2 = a.planMcpConfig(root, CFG)
    expect(plan2.current).toBe(plan2.next)
  })

  it('handles quoted TOML keys and .env sub-table without mangling sibling tables', () => {
    mkdirSync(chome, { recursive: true })
    const toml = [
      '# keep header comment',
      '["mcp_servers"."agent-switch"]',
      'command = "C:/old/node.exe"',
      'args = [',
      '  "C:/old/start.js"',
      ']',
      '',
      '[mcp_servers."agent-switch".env]',
      'AGENT_SWITCH_DB_PATH = "C:/old/db.sqlite"',
      'AGENT_SWITCH_AGENT_ID = "codex"',
      '',
      '[mcp_servers.other]',
      'command = "other"',
      '',
      '[mcp_servers.other.env]',
      'KEEP = "yes"',
      ''
    ].join('\n')
    writeFileSync(join(chome, 'config.toml'), toml, 'utf8')

    expect(parseTomlTableHeader('["mcp_servers"."agent-switch"]')).toEqual([
      'mcp_servers',
      'agent-switch'
    ])
    expect(parseTomlTableHeader('[mcp_servers."agent-switch".env] # note')).toEqual([
      'mcp_servers',
      'agent-switch',
      'env'
    ])

    const a = createCodexAdapter({ home: chome })
    const inspectedBefore = a.inspectMcpConfig?.()
    expect(inspectedBefore?.valid).toBe(true)
    expect(inspectedBefore?.command).toBe('C:/old/node.exe')
    expect(inspectedBefore?.args).toEqual(['C:/old/start.js'])
    expect(inspectedBefore?.env?.AGENT_SWITCH_DB_PATH).toBe('C:/old/db.sqlite')

    const stale = a.mcpConfigStatus(root, undefined, {
      command: CFG.nodePath,
      args: [CFG.serverEntry],
      env: { AGENT_SWITCH_DB_PATH: CFG.dbPath }
    })
    expect(stale.configured).toBe(true)
    expect(stale.needsRepair).toBe(true)
    expect(stale.detail).toContain('command')

    applyWrite(a.planMcpConfig(root, CFG))
    const saved = readFileSync(join(chome, 'config.toml'), 'utf8')
    expect(saved).toContain('# keep header comment')
    expect(saved).toContain('[mcp_servers.other]')
    expect(saved).toContain('[mcp_servers.other.env]')
    expect(saved).toContain('KEEP = "yes"')
    // Old quoted table and its .env sub-table must both be removed
    expect(saved).not.toContain('["mcp_servers"."agent-switch"]')
    expect(saved).not.toContain('[mcp_servers."agent-switch".env]')
    expect(saved).not.toContain('C:/old/start.js')
    expect(a.mcpConfigStatus(root, undefined, { command: CFG.nodePath, args: [CFG.serverEntry] }).needsRepair).toBeUndefined()
  })

  it('replaces global section and auto-cleans legacy per-project sections', () => {
    mkdirSync(chome, { recursive: true })
    writeFileSync(
      join(chome, 'config.toml'),
      '[mcp_servers."cross-agent-sync"]\ncommand = "old-global"\n\n[mcp_servers.cross-agent-sync-2363e5c4]\ncommand = "old"\n\n[mcp_servers.cross-agent-sync-99aaaaaa]\ncommand = "old2"\n\n[mcp_servers.other]\ncommand = "y"\n',
      'utf8'
    )
    const a = createCodexAdapter({ home: chome })
    expect(a.mcpConfigStatus(root).detail).toContain('3 条旧版配置')

    const plan = a.planMcpConfig(root, { ...CFG, serverEntry: 'C:/new/start.js' })
    const res = applyWrite(plan)
    const saved = readFileSync(join(chome, 'config.toml'), 'utf8')
    expect(saved).toContain('C:/new/start.js')
    expect(saved).not.toContain('"old"')
    expect(saved).not.toContain('"old-global"')
    expect(saved).not.toContain('cross-agent-sync')
    expect(saved).toContain(GLOBAL_SECTION)
    expect(saved).toContain('[mcp_servers.other]')
    expect(readFileSync(res.backupPath!, 'utf8')).toContain('"old"')
  })

  it('removeMcpConfig with projectId keeps global section and removes only legacy section', () => {
    mkdirSync(chome, { recursive: true })
    const a = createCodexAdapter({ home: chome })
    applyWrite(a.planMcpConfig(root, CFG))
    const withLegacy =
      readFileSync(join(chome, 'config.toml'), 'utf8') +
      '\n[mcp_servers.cross-agent-sync-2363e5c4]\ncommand = "old"\n'
    writeFileSync(join(chome, 'config.toml'), withLegacy, 'utf8')

    a.removeMcpConfig(root, LEGACY_PID)
    const afterProj = readFileSync(join(chome, 'config.toml'), 'utf8')
    expect(hasSection(afterProj, 'mcp_servers.cross-agent-sync-2363e5c4')).toBe(false)
    expect(hasSection(afterProj, 'mcp_servers.agent-switch')).toBe(true)

    a.removeMcpConfig()
    const afterAll = readFileSync(join(chome, 'config.toml'), 'utf8')
    expect(hasSection(afterAll, 'mcp_servers.agent-switch')).toBe(false)
  })

  it('section primitives: replace/remove keep surrounding content', () => {
    const base = 'top = 1\n\n[a]\nx = 1\n\n[b]\ny = 2\n'
    const replaced = replaceOrAppendSection(base, 'a', '[a]\nx = 9')
    expect(replaced).toContain('top = 1')
    expect(replaced).toContain('[b]')
    expect(replaced).toContain('x = 9')
    const removed = removeSection(replaced, 'a')
    expect(removed).not.toContain('[a]')
    expect(removed).toContain('[b]')
    expect(removed).toContain('top = 1')
  })

  it('merges AGENTS.md rules file at the project root preserving user text', () => {
    const a = createCodexAdapter({ home: chome })
    const agentsPath = join(root, 'AGENTS.md')
    writeFileSync(agentsPath, '# Existing Codex Rules\n', 'utf8')
    const f = a.rulesFile(root)
    expect(f.path).toBe(agentsPath)
    expect(f.content).toContain('# Existing Codex Rules')
    expect(f.content).toContain(RULES_START_MARKER)
    expect(hasManagedRules(f.content)).toBe(true)
  })
})
