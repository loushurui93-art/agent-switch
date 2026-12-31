import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_START_MARKER, applyWrite, hasManagedRules } from '@agent-switch/adapter-common'
import { createClaudeCodeAdapter, claudeMdContent } from '../src'

let chome: string
let root: string
const originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR

beforeEach(() => {
  chome = mkdtempSync(join(tmpdir(), 'cas-clhome-'))
  root = mkdtempSync(join(tmpdir(), 'cas-proj-'))
  delete process.env.CLAUDE_CONFIG_DIR
})

afterEach(() => {
  if (originalClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir
})

const CFG = {
  dbPath: 'C:/data/cas.db',
  agentId: 'claude-code',
  serverEntry: 'C:/srv/dist/start.js',
  nodePath: 'C:/node/node.exe'
}
const GLOBAL_NAME = 'agent-switch'
const LEGACY_PID = '2363e5c4-a254-4888-ba88-1e7abe25b3cb'
const LEGACY_ENTRY = 'cross-agent-sync-2363e5c4'
const LEGACY_GLOBAL_ENTRY = 'cross-agent-sync'

describe('claude-code adapter', () => {
  it('detects installation by the .claude home and respects CLAUDE_CONFIG_DIR', () => {
    const a = createClaudeCodeAdapter({ home: chome })
    expect(a.detectInstallation()).toBe(true)
    expect(createClaudeCodeAdapter({ home: join(chome, 'no') }).detectInstallation()).toBe(false)

    const envDir = mkdtempSync(join(tmpdir(), 'cas-clenv-'))
    process.env.CLAUDE_CONFIG_DIR = envDir
    const envAdapter = createClaudeCodeAdapter()
    expect(envAdapter.detectInstallation()).toBe(true)
    expect(envAdapter.mcpConfigStatus(root).path).toBe(join(envDir, '.claude.json'))
    applyWrite(envAdapter.planMcpConfig(root, CFG))
    expect(envAdapter.mcpConfigStatus(root).configured).toBe(true)
    expect(readFileSync(join(envDir, '.claude.json'), 'utf8')).toContain(CFG.serverEntry)
  })

  it('writes a single global MCP entry, handles BOM JSON, inspects entries, and detects stale paths', () => {
    const cfgPath = join(chome, '.claude.json')
    writeFileSync(
      cfgPath,
      `\uFEFF${JSON.stringify({
        mcpServers: {
          other: { command: 'x' },
          [LEGACY_ENTRY]: { command: 'old' },
          [LEGACY_GLOBAL_ENTRY]: { command: 'old-global' }
        }
      })}`,
      'utf8'
    )
    const a = createClaudeCodeAdapter({ home: chome })
    expect(a.mcpConfigStatus(root).detail).toContain('2 条旧版全局配置')

    applyWrite(a.planMcpConfig(root, CFG))

    const saved = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(saved.mcpServers.other).toEqual({ command: 'x' })
    expect(saved.mcpServers[LEGACY_ENTRY]).toBeUndefined()
    expect(saved.mcpServers[LEGACY_GLOBAL_ENTRY]).toBeUndefined()
    const entry = saved.mcpServers[GLOBAL_NAME]
    expect(entry.command).toBe(CFG.nodePath)
    expect(entry.args[0]).toBe(CFG.serverEntry)
    expect(entry.env.AGENT_SWITCH_DB_PATH).toBe(CFG.dbPath)
    expect(entry.env.AGENT_SWITCH_PROJECT_ID).toBeUndefined()
    expect(a.mcpConfigStatus(root).configured).toBe(true)

    const inspected = a.inspectMcpConfig?.()
    expect(inspected?.exists).toBe(true)
    expect(inspected?.valid).toBe(true)
    expect(inspected?.command).toBe(CFG.nodePath)
    expect(inspected?.args).toEqual([CFG.serverEntry])

    const stale = a.mcpConfigStatus(root, undefined, {
      command: 'C:/different/node.exe',
      args: [CFG.serverEntry]
    })
    expect(stale.configured).toBe(true)
    expect(stale.needsRepair).toBe(true)
    expect(stale.detail).toContain('command')
  })

  it('detects project-level .mcp.json shadowing of global agent-switch', () => {
    const a = createClaudeCodeAdapter({ home: chome })
    applyWrite(a.planMcpConfig(root, CFG))
    const projMcp = join(root, '.mcp.json')
    writeFileSync(
      projMcp,
      JSON.stringify({ mcpServers: { [GLOBAL_NAME]: { command: 'shadow' } } }),
      'utf8'
    )
    const status = a.mcpConfigStatus(root)
    expect(status.shadowed).toBe(true)
    expect(status.shadowedBy).toBe(projMcp)
  })

  it('refuses to touch invalid JSON or arrays and cleans legacy .mcp.json without dropping global entry', () => {
    const cfgPath = join(chome, '.claude.json')
    const a = createClaudeCodeAdapter({ home: chome })
    writeFileSync(cfgPath, '{bad', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)
    expect(a.mcpConfigStatus(root).needsRepair).toBe(true)

    writeFileSync(cfgPath, '["not","object"]', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)

    writeFileSync(cfgPath, JSON.stringify({ mcpServers: {} }), 'utf8')
    applyWrite(a.planMcpConfig(root, CFG))

    mkdirSync(root, { recursive: true })
    writeFileSync(
      join(root, '.mcp.json'),
      JSON.stringify({ mcpServers: { [LEGACY_ENTRY]: { command: 'x' }, keep: { command: 'y' } } }),
      'utf8'
    )
    a.removeMcpConfig(root, LEGACY_PID)

    const projSaved = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'))
    expect(projSaved.mcpServers[LEGACY_ENTRY]).toBeUndefined()
    expect(projSaved.mcpServers.keep).toEqual({ command: 'y' })

    const userSaved = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(userSaved.mcpServers[GLOBAL_NAME]).toBeTruthy()

    a.removeMcpConfig()
    const afterAll = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(afterAll.mcpServers[GLOBAL_NAME]).toBeUndefined()
  })

  it('generates and merges a fenced CLAUDE.md importing @AGENTS.md', () => {
    const a = createClaudeCodeAdapter({ home: chome })
    const claudePath = join(root, 'CLAUDE.md')
    writeFileSync(claudePath, '# Project Specific Claude Notes\n', 'utf8')
    const f = a.rulesFile(root)
    expect(f.path).toBe(claudePath)
    expect(f.content).toContain('# Project Specific Claude Notes')
    expect(f.content).toContain(RULES_START_MARKER)
    expect(f.content).toContain('@AGENTS.md')
    expect(hasManagedRules(claudeMdContent('demo'))).toBe(true)
    expect(claudeMdContent('demo')).toContain('managed by agent-switch')
  })
})
