import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_START_MARKER, applyWrite, hasManagedRules } from '@agent-switch/adapter-common'
import { createAntigravityAdapter } from '../src'

let dataDir: string
let configDir: string
let root: string

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'cas-agyhome-'))
  dataDir = join(base, 'antigravity')
  configDir = join(base, 'config')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(configDir, { recursive: true })
  root = mkdtempSync(join(tmpdir(), 'cas-proj-'))
})

const CFG = {
  dbPath: 'C:/data/cas.db',
  agentId: 'antigravity',
  serverEntry: 'C:/srv/dist/start.js',
  nodePath: 'C:/node/node.exe'
}
const GLOBAL_NAME = 'agent-switch'
const LEGACY_PID = '2363e5c4-a254-4888-ba88-1e7abe25b3cb'
const LEGACY_ENTRY = 'cross-agent-sync-2363e5c4'
const LEGACY_GLOBAL_ENTRY = 'cross-agent-sync'

describe('antigravity adapter', () => {
  it('detects installation strictly by antigravity dataDir (not configDir alone)', () => {
    expect(createAntigravityAdapter({ dataDir, configDir }).detectInstallation()).toBe(true)
    expect(
      createAntigravityAdapter({
        dataDir: join(dataDir, 'missing'),
        configDir
      }).detectInstallation()
    ).toBe(false)
    // Stray file at dataDir path must not count as an installation directory
    const filePath = join(root, 'not-a-dir')
    writeFileSync(filePath, 'x', 'utf8')
    expect(
      createAntigravityAdapter({ dataDir: filePath, configDir }).detectInstallation()
    ).toBe(false)
  })

  it('handles missing, 0-byte, and UTF-8 BOM mcp_config.json cleanly', () => {
    const a = createAntigravityAdapter({ dataDir, configDir })
    const cfgPath = join(configDir, 'mcp_config.json')

    // Missing file
    expect(a.mcpConfigStatus().configured).toBe(false)
    expect(a.inspectMcpConfig?.()).toEqual({ exists: false, valid: false })
    applyWrite(a.planMcpConfig(root, CFG))
    expect(a.mcpConfigStatus().configured).toBe(true)

    // 0-byte / whitespace-only file (verified on fresh Antigravity installs)
    writeFileSync(cfgPath, '', 'utf8')
    expect(a.mcpConfigStatus().configured).toBe(false)
    applyWrite(a.planMcpConfig(root, CFG))
    const saved = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(saved.mcpServers[GLOBAL_NAME].args[0]).toBe(CFG.serverEntry)
    expect(saved.mcpServers[GLOBAL_NAME].env.AGENT_SWITCH_AGENT_ID).toBe('antigravity')

    // UTF-8 BOM-prefixed JSON
    writeFileSync(
      cfgPath,
      `\uFEFF${JSON.stringify({
        mcpServers: {
          keep: { command: 'node', args: ['k.js'] },
          [GLOBAL_NAME]: {
            command: CFG.nodePath,
            args: [CFG.serverEntry],
            env: { AGENT_SWITCH_DB_PATH: CFG.dbPath, AGENT_SWITCH_AGENT_ID: 'antigravity' }
          }
        }
      })}`,
      'utf8'
    )
    expect(a.mcpConfigStatus().configured).toBe(true)
    const inspected = a.inspectMcpConfig?.()
    expect(inspected?.valid).toBe(true)
    expect(inspected?.command).toBe(CFG.nodePath)
    expect(inspected?.args).toEqual([CFG.serverEntry])

    // Stale path detection via expected
    const stale = a.mcpConfigStatus(root, undefined, {
      command: CFG.nodePath,
      args: ['C:/new/start.js']
    })
    expect(stale.configured).toBe(true)
    expect(stale.needsRepair).toBe(true)
    expect(stale.detail).toContain('args')
  })

  it('preserves existing servers, cleans legacy entries, rejects malformed JSON and arrays', () => {
    const cfgPath = join(configDir, 'mcp_config.json')
    const a = createAntigravityAdapter({ dataDir, configDir })

    writeFileSync(cfgPath, '{bad json', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)
    expect(a.mcpConfigStatus().needsRepair).toBe(true)

    writeFileSync(cfgPath, '[]', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)
    expect(a.inspectMcpConfig?.().valid).toBe(false)

    writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          other: { command: 'node', args: ['other.js'] },
          [LEGACY_ENTRY]: { command: 'old' },
          [LEGACY_GLOBAL_ENTRY]: { command: 'old-global' }
        }
      }),
      'utf8'
    )
    expect(a.mcpConfigStatus().detail).toContain('2 条旧版配置')

    applyWrite(a.planMcpConfig(root, CFG))
    const saved = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(saved.mcpServers.other).toEqual({ command: 'node', args: ['other.js'] })
    expect(saved.mcpServers[LEGACY_ENTRY]).toBeUndefined()
    expect(saved.mcpServers[LEGACY_GLOBAL_ENTRY]).toBeUndefined()
    expect(saved.mcpServers[GLOBAL_NAME].env.AGENT_SWITCH_PROJECT_ID).toBeUndefined()

    // Per-project removal should not delete the global server
    a.removeMcpConfig(root, LEGACY_PID)
    expect(a.mcpConfigStatus().configured).toBe(true)

    // Global removal deletes it while keeping unrelated servers
    a.removeMcpConfig()
    const afterRemove = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(afterRemove.mcpServers[GLOBAL_NAME]).toBeUndefined()
    expect(afterRemove.mcpServers.other).toEqual({ command: 'node', args: ['other.js'] })
  })

  it('merges shared AGENTS.md rules file without overwriting user rules', () => {
    const a = createAntigravityAdapter({ dataDir, configDir })
    const agentsPath = join(root, 'AGENTS.md')
    writeFileSync(agentsPath, '# Custom Antigravity Notes\n', 'utf8')
    const f = a.rulesFile(root)
    expect(f.path).toBe(agentsPath)
    expect(f.content).toContain('# Custom Antigravity Notes')
    expect(f.content).toContain(RULES_START_MARKER)
    expect(hasManagedRules(f.content)).toBe(true)
  })
})
