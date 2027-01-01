import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RULES_END_MARKER,
  RULES_START_MARKER,
  applyWrite,
  hasManagedRules,
  planWrite
} from '@agent-switch/adapter-common'
import { createKimiCodeAdapter, serverNameFor } from '../src/index'

const tempDirs: string[] = []
function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'as-kimi-adapter-'))
  tempDirs.push(dir)
  return dir
}

const origKimiHome = process.env.KIMI_CODE_HOME
const origKimiShare = process.env.KIMI_SHARE_DIR

afterEach(() => {
  if (origKimiHome === undefined) delete process.env.KIMI_CODE_HOME
  else process.env.KIMI_CODE_HOME = origKimiHome
  if (origKimiShare === undefined) delete process.env.KIMI_SHARE_DIR
  else process.env.KIMI_SHARE_DIR = origKimiShare
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('createKimiCodeAdapter', () => {
  it('detects installation accurately for dir, missing path, file, env override, and legacy fallback', () => {
    const base = makeTemp()
    const missing = join(base, 'missing')
    const asFile = join(base, 'file')
    writeFileSync(asFile, 'not a dir', 'utf8')
    const home = join(base, '.kimi-code')
    const legacy = join(base, '.kimi')

    expect(createKimiCodeAdapter({ home: missing }).detectInstallation()).toBe(false)
    expect(createKimiCodeAdapter({ home: asFile }).detectInstallation()).toBe(false)

    mkdirSync(home, { recursive: true })
    expect(createKimiCodeAdapter({ home }).detectInstallation()).toBe(true)

    // KIMI_CODE_HOME override
    const envHome = join(base, 'env-kimi')
    process.env.KIMI_CODE_HOME = envHome
    expect(createKimiCodeAdapter().detectInstallation()).toBe(false)
    mkdirSync(envHome, { recursive: true })
    expect(createKimiCodeAdapter().detectInstallation()).toBe(true)
    expect(createKimiCodeAdapter().mcpConfigStatus().path).toBe(join(envHome, 'mcp.json'))

    // Legacy fallback when primary default does not exist
    delete process.env.KIMI_CODE_HOME
    mkdirSync(legacy, { recursive: true })
    expect(createKimiCodeAdapter({ legacyHome: legacy }).detectInstallation()).toBe(true)
  })

  it('merges AGENTS.md rules safely with fenced markers and preserves original backup', () => {
    const base = makeTemp()
    const home = join(base, '.kimi-code')
    const project = join(base, 'demo-proj')
    mkdirSync(home, { recursive: true })
    mkdirSync(project, { recursive: true })

    const rulesPath = join(project, 'AGENTS.md')
    writeFileSync(rulesPath, '# My Rules\n\nAlways keep tests fast.\n', 'utf8')

    const adapter = createKimiCodeAdapter({ home })
    const plan1 = planWrite(adapter.rulesFile(project))
    expect(plan1.next).toContain('# My Rules')
    expect(plan1.next).toContain('Always keep tests fast.')
    expect(plan1.next).toContain(RULES_START_MARKER)
    expect(plan1.next).toContain(RULES_END_MARKER)
    expect(hasManagedRules(plan1.next)).toBe(true)

    const res1 = applyWrite(plan1)
    expect(res1.backupPath).not.toBeNull()
    const origBackup = readFileSync(res1.backupPath!, 'utf8')
    expect(origBackup).toBe('# My Rules\n\nAlways keep tests fast.\n')

    // Re-running is a no-op and leaves .bak untouched
    const plan2 = planWrite(adapter.rulesFile(project))
    expect(plan2.current).toBe(plan2.next)
    const res2 = applyWrite(plan2)
    expect(res2.backupPath).toBeNull()
    expect(readFileSync(res1.backupPath!, 'utf8')).toBe(origBackup)
  })

  it('plans, applies, preserves siblings, handles BOM/0-byte, and cleans legacy keys', () => {
    const base = makeTemp()
    const home = join(base, '.kimi-code')
    const project = join(base, 'proj')
    mkdirSync(home, { recursive: true })
    mkdirSync(project, { recursive: true })

    const cfgPath = join(home, 'mcp.json')
    const adapter = createKimiCodeAdapter({ home })

    // 0-byte file
    writeFileSync(cfgPath, '', 'utf8')
    expect(adapter.inspectMcpConfig?.()).toEqual({ exists: false, valid: false })

    // UTF-8 BOM + sibling server + legacy key
    writeFileSync(
      cfgPath,
      '\uFEFF' +
        JSON.stringify(
          {
            extraTop: true,
            mcpServers: {
              github: { command: 'npx', args: ['-y', '@mcp/github'] },
              'cross-agent-sync': { command: 'old', args: [] },
              [serverNameFor('abcdef12-3456-7890-abcd-ef1234567890')]: { command: 'old', args: [] }
            }
          },
          null,
          2
        ),
      'utf8'
    )

    const plan = adapter.planMcpConfig(project, {
      dbPath: join(base, 'agent-switch.db'),
      agentId: 'kimi-code',
      serverEntry: join(base, 'start.js'),
      nodePath: 'node',
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    applyWrite(plan)

    const written = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(written.extraTop).toBe(true)
    expect(written.mcpServers.github).toEqual({ command: 'npx', args: ['-y', '@mcp/github'] })
    expect(written.mcpServers['cross-agent-sync']).toBeUndefined()
    expect(written.mcpServers[serverNameFor('abcdef12-3456-7890-abcd-ef1234567890')]).toBeUndefined()
    expect(written.mcpServers['agent-switch']).toEqual({
      command: 'node',
      args: [join(base, 'start.js')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        AGENT_SWITCH_DB_PATH: join(base, 'agent-switch.db'),
        AGENT_SWITCH_AGENT_ID: 'kimi-code'
      }
    })

    const expected = {
      command: 'node',
      args: [join(base, 'start.js')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        AGENT_SWITCH_DB_PATH: join(base, 'agent-switch.db'),
        AGENT_SWITCH_AGENT_ID: 'kimi-code'
      }
    }
    expect(adapter.mcpConfigStatus(project, undefined, expected)).toMatchObject({
      configured: true,
      shadowed: false,
      needsRepair: undefined
    })

    // Stale path reports needsRepair
    expect(
      adapter.mcpConfigStatus(project, undefined, { ...expected, args: [join(base, 'moved.js')] })
    ).toMatchObject({
      configured: true,
      needsRepair: true
    })

    // Project shadowing via .kimi-code/mcp.json
    const projKimi = join(project, '.kimi-code')
    mkdirSync(projKimi, { recursive: true })
    const projMcp = join(projKimi, 'mcp.json')
    writeFileSync(
      projMcp,
      JSON.stringify({ mcpServers: { 'agent-switch': { command: 'override', args: [] } } }),
      'utf8'
    )
    const shadowed = adapter.mcpConfigStatus(project, undefined, expected)
    expect(shadowed.shadowed).toBe(true)
    expect(shadowed.shadowedBy).toBe(projMcp)

    // Safe disconnect preserves sibling server
    adapter.removeMcpConfig()
    const afterRemove = JSON.parse(readFileSync(cfgPath, 'utf8'))
    expect(afterRemove.mcpServers.github).toEqual({ command: 'npx', args: ['-y', '@mcp/github'] })
    expect(afterRemove.mcpServers['agent-switch']).toBeUndefined()
  })

  it('rejects malformed JSON and non-object mcpServers cleanly', () => {
    const base = makeTemp()
    const home = join(base, '.kimi-code')
    mkdirSync(home, { recursive: true })
    const cfgPath = join(home, 'mcp.json')
    const adapter = createKimiCodeAdapter({ home })

    writeFileSync(cfgPath, '{not json', 'utf8')
    expect(adapter.inspectMcpConfig?.().valid).toBe(false)
    expect(adapter.mcpConfigStatus().needsRepair).toBe(true)
    expect(() =>
      adapter.planMcpConfig(base, {
        dbPath: 'db',
        agentId: 'kimi-code',
        serverEntry: 'start.js'
      })
    ).toThrow(/not valid JSON/)

    writeFileSync(cfgPath, JSON.stringify({ mcpServers: ['bad'] }), 'utf8')
    expect(adapter.inspectMcpConfig?.().valid).toBe(false)
    expect(() =>
      adapter.planMcpConfig(base, {
        dbPath: 'db',
        agentId: 'kimi-code',
        serverEntry: 'start.js'
      })
    ).toThrow(/non-object mcpServers/)
  })

  it('cleans legacy project-scoped entries from user and project mcp.json', () => {
    const base = makeTemp()
    const home = join(base, '.kimi-code')
    const project = join(base, 'proj')
    const projKimi = join(project, '.kimi-code')
    mkdirSync(home, { recursive: true })
    mkdirSync(projKimi, { recursive: true })

    const projectId = 'abcdef12-3456-7890-abcd-ef1234567890'
    const legacyName = serverNameFor(projectId)
    const userCfg = join(home, 'mcp.json')
    const projCfg = join(projKimi, 'mcp.json')

    writeFileSync(
      userCfg,
      JSON.stringify({ mcpServers: { [legacyName]: { command: 'old' }, keep: { command: 'ok' } } }),
      'utf8'
    )
    writeFileSync(
      projCfg,
      JSON.stringify({ mcpServers: { [legacyName]: { command: 'old' }, other: { command: 'ok' } } }),
      'utf8'
    )

    const adapter = createKimiCodeAdapter({ home })
    adapter.removeMcpConfig(project, projectId)

    expect(existsSync(userCfg)).toBe(true)
    expect(JSON.parse(readFileSync(userCfg, 'utf8')).mcpServers).toEqual({ keep: { command: 'ok' } })
    expect(JSON.parse(readFileSync(projCfg, 'utf8')).mcpServers).toEqual({ other: { command: 'ok' } })
  })
})
