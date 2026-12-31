import { beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_START_MARKER, applyWrite, hasManagedRules } from '@agent-switch/adapter-common'
import { createZcodeAdapter } from '../src'

let zhome: string
let root: string

beforeEach(() => {
  zhome = mkdtempSync(join(tmpdir(), 'cas-zhome-'))
  root = mkdtempSync(join(tmpdir(), 'cas-proj-'))
})

const CFG = {
  dbPath: 'C:/data/cas.db',
  agentId: 'zcode',
  serverEntry: 'C:/srv/dist/start.js',
  nodePath: 'C:/node/node.exe'
}

const USER_CONFIG = (home: string): string => join(home, 'cli', 'config.json')
const GLOBAL_NAME = 'agent-switch'
const LEGACY_PID = '2363e5c4-a254-4888-ba88-1e7abe25b3cb'
const LEGACY_ENTRY = 'cross-agent-sync-2363e5c4'
const LEGACY_GLOBAL_ENTRY = 'cross-agent-sync'

describe('zcode adapter', () => {
  it('detects installation by the .zcode home', () => {
    const a = createZcodeAdapter({ home: zhome })
    expect(a.detectInstallation()).toBe(true)
    expect(createZcodeAdapter({ home: join(zhome, 'missing') }).detectInstallation()).toBe(false)
  })

  it('writes a single global entry into USER-level config, handles BOM, inspects, and detects stale paths', () => {
    mkdirSync(join(zhome, 'cli'), { recursive: true })
    writeFileSync(
      USER_CONFIG(zhome),
      `\uFEFF${JSON.stringify({ plugins: { keep: true }, mcp: { servers: { other: { command: 'x' } } } })}`,
      'utf8'
    )
    const a = createZcodeAdapter({ home: zhome })
    applyWrite(a.planMcpConfig(root, CFG))

    const saved = JSON.parse(readFileSync(USER_CONFIG(zhome), 'utf8'))
    expect(saved.plugins.keep).toBe(true)
    expect(saved.mcp.servers.other).toEqual({ command: 'x' })
    const entry = saved.mcp.servers[GLOBAL_NAME]
    expect(entry.type).toBe('stdio')
    expect(entry.command).toBe(CFG.nodePath)
    expect(entry.args[0]).toBe(CFG.serverEntry)
    expect(entry.env.AGENT_SWITCH_DB_PATH).toBe(CFG.dbPath)
    expect(entry.env.AGENT_SWITCH_PROJECT_ID).toBeUndefined()
    // strict schema: no unknown keys
    expect(Object.keys(entry).sort()).toEqual(['args', 'command', 'env', 'type'])
    expect(a.mcpConfigStatus(root).configured).toBe(true)

    const inspected = a.inspectMcpConfig?.()
    expect(inspected?.valid).toBe(true)
    expect(inspected?.command).toBe(CFG.nodePath)
    expect(inspected?.args).toEqual([CFG.serverEntry])

    const stale = a.mcpConfigStatus(root, undefined, {
      command: CFG.nodePath,
      args: [CFG.serverEntry],
      env: { AGENT_SWITCH_DB_PATH: 'C:/moved/cas.db' }
    })
    expect(stale.configured).toBe(true)
    expect(stale.needsRepair).toBe(true)
    expect(stale.detail).toContain('env.AGENT_SWITCH_DB_PATH')
  })

  it('auto-cleans legacy per-project entries while upgrading to global entry', () => {
    mkdirSync(join(zhome, 'cli'), { recursive: true })
    writeFileSync(
      USER_CONFIG(zhome),
      JSON.stringify({
        mcp: {
          servers: {
            [LEGACY_ENTRY]: { command: 'old' },
            [LEGACY_GLOBAL_ENTRY]: { command: 'old-global' },
            'cross-agent-sync-99aaaaaa': { command: 'old2' },
            keepOther: { command: 'z' }
          }
        }
      }),
      'utf8'
    )
    const a = createZcodeAdapter({ home: zhome })
    expect(a.mcpConfigStatus(root).detail).toContain('3 条旧版配置')

    applyWrite(a.planMcpConfig(root, CFG))
    const saved = JSON.parse(readFileSync(USER_CONFIG(zhome), 'utf8'))
    expect(saved.mcp.servers[LEGACY_ENTRY]).toBeUndefined()
    expect(saved.mcp.servers[LEGACY_GLOBAL_ENTRY]).toBeUndefined()
    expect(saved.mcp.servers['cross-agent-sync-99aaaaaa']).toBeUndefined()
    expect(saved.mcp.servers.keepOther).toEqual({ command: 'z' })
    expect(saved.mcp.servers[GLOBAL_NAME]).toBeTruthy()
    expect(a.mcpConfigStatus(root).detail).toBeUndefined()
  })

  it('refuses to touch invalid JSON, arrays, or non-object mcp/servers fields', () => {
    mkdirSync(join(zhome, 'cli'), { recursive: true })
    const a = createZcodeAdapter({ home: zhome })

    writeFileSync(USER_CONFIG(zhome), '{broken', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)
    expect(a.mcpConfigStatus(root).needsRepair).toBe(true)

    writeFileSync(USER_CONFIG(zhome), '[]', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not valid JSON/)
    expect(a.inspectMcpConfig?.().valid).toBe(false)

    writeFileSync(USER_CONFIG(zhome), JSON.stringify({ mcp: [] }), 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/non-object mcp field/)
    expect(a.mcpConfigStatus(root).needsRepair).toBe(true)

    writeFileSync(USER_CONFIG(zhome), JSON.stringify({ mcp: { servers: [] } }), 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/non-object mcp\.servers field/)
    expect(a.mcpConfigStatus(root).needsRepair).toBe(true)
  })

  it('removeMcpConfig with projectId removes only legacy entry and keeps global server intact', () => {
    mkdirSync(join(zhome, 'cli'), { recursive: true })
    const a = createZcodeAdapter({ home: zhome })
    applyWrite(a.planMcpConfig(root, CFG))
    const parsed = JSON.parse(readFileSync(USER_CONFIG(zhome), 'utf8'))
    parsed.mcp.servers[LEGACY_ENTRY] = { command: 'legacy' }
    writeFileSync(USER_CONFIG(zhome), JSON.stringify(parsed), 'utf8')

    a.removeMcpConfig(root, LEGACY_PID)
    const afterProj = JSON.parse(readFileSync(USER_CONFIG(zhome), 'utf8'))
    expect(afterProj.mcp.servers[LEGACY_ENTRY]).toBeUndefined()
    expect(afterProj.mcp.servers[GLOBAL_NAME]).toBeTruthy()

    // Removing without projectId cleans the global entry too
    a.removeMcpConfig()
    const afterAll = JSON.parse(readFileSync(USER_CONFIG(zhome), 'utf8'))
    expect(afterAll.mcp.servers[GLOBAL_NAME]).toBeUndefined()
    expect(existsSync(USER_CONFIG(zhome))).toBe(true)
  })

  it('merges AGENTS.md rules file preserving user text', () => {
    const a = createZcodeAdapter({ home: zhome })
    const agentsPath = join(root, 'AGENTS.md')
    writeFileSync(agentsPath, '# ZCode User Rules\n', 'utf8')
    const f = a.rulesFile(root)
    expect(f.path).toBe(agentsPath)
    expect(f.content).toContain('# ZCode User Rules')
    expect(f.content).toContain(RULES_START_MARKER)
    expect(f.content).toContain('get_work_briefing')
    expect(f.content).toContain('create_handoff')
    expect(hasManagedRules(f.content)).toBe(true)
  })
})
