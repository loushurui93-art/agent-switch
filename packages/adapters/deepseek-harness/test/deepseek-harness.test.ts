import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_START_MARKER, applyWrite, hasManagedRules } from '@agent-switch/adapter-common'
import {
  createDeepSeekHarnessAdapter,
  extractCordisPatchBlock,
  removeCordisPatchBlock,
  upsertCordisPatchBlock
} from '../src'

let dshHome: string
let root: string

beforeEach(() => {
  dshHome = mkdtempSync(join(tmpdir(), 'cas-dshhome-'))
  mkdirSync(dshHome, { recursive: true })
  root = mkdtempSync(join(tmpdir(), 'cas-proj-'))
})

const CFG = {
  dbPath: 'C:\\data\\cas.db',
  agentId: 'deepseek-harness',
  serverEntry: 'C:\\srv\\dist\\start.js',
  nodePath: 'C:\\node\\node.exe'
}

describe('deepseek-harness adapter', () => {
  it('detects installation by .dsh home directory', () => {
    expect(createDeepSeekHarnessAdapter({ home: dshHome }).detectInstallation()).toBe(true)
    expect(
      createDeepSeekHarnessAdapter({ home: join(dshHome, 'missing') }).detectInstallation()
    ).toBe(false)
  })

  it('writes fenced MCP block into missing or empty-array cordis.patch.yml and updates idempotently', () => {
    const a = createDeepSeekHarnessAdapter({ home: dshHome })
    const patchPath = join(dshHome, 'cordis.patch.yml')

    // Missing file
    expect(a.mcpConfigStatus().configured).toBe(false)
    expect(a.inspectMcpConfig?.()).toEqual({ exists: false, valid: false })
    applyWrite(a.planMcpConfig(root, CFG))
    expect(a.mcpConfigStatus().configured).toBe(true)
    const first = readFileSync(patchPath, 'utf8')
    expect(first).toContain('@deepseek-ai/dsh-mcp-client')
    expect(first).toContain('serverName: "agent-switch"')
    expect(first).toContain('C:\\\\data\\\\cas.db')

    const inspected = a.inspectMcpConfig?.()
    expect(inspected?.valid).toBe(true)
    expect(inspected?.command).toBe(CFG.nodePath)
    expect(inspected?.args).toEqual([CFG.serverEntry])
    expect(inspected?.env?.AGENT_SWITCH_DB_PATH).toBe(CFG.dbPath)

    // Stale path detection
    const stale = a.mcpConfigStatus(root, undefined, {
      command: CFG.nodePath,
      args: ['C:\\new\\start.js']
    })
    expect(stale.configured).toBe(true)
    expect(stale.needsRepair).toBe(true)
    expect(stale.detail).toContain('args')

    // Idempotent second write updates in place without duplicating markers
    applyWrite(a.planMcpConfig(root, { ...CFG, extraEnv: { ELECTRON_RUN_AS_NODE: '1' } }))
    const second = readFileSync(patchPath, 'utf8')
    expect(second.match(/# agent-switch:start/g)).toHaveLength(1)
    expect(second).toContain('ELECTRON_RUN_AS_NODE: "1"')

    // Migrates legacy pre-1.0 cross-agent-sync marker block automatically
    writeFileSync(
      patchPath,
      '# user header\n# cross-agent-sync:start\n- insert:\n    - id: mcp-cross-agent-sync\n# cross-agent-sync:end\n',
      'utf8'
    )
    expect(a.mcpConfigStatus().detail).toContain('检测到旧版配置')
    applyWrite(a.planMcpConfig(root, CFG))
    const migrated = readFileSync(patchPath, 'utf8')
    expect(migrated).not.toContain('cross-agent-sync:start')
    expect(migrated).toContain('# agent-switch:start')
    expect(migrated).toContain('# user header')
  })

  it('handles YAML document separator --- and [] with trailing comment', () => {
    const patchPath = join(dshHome, 'cordis.patch.yml')
    const a = createDeepSeekHarnessAdapter({ home: dshHome })

    writeFileSync(patchPath, '---\n[] # keep this comment\n', 'utf8')
    applyWrite(a.planMcpConfig(root, CFG))
    const afterInsert = readFileSync(patchPath, 'utf8')
    expect(afterInsert).toContain('---')
    expect(afterInsert).toContain('# keep this comment')
    expect(afterInsert).not.toMatch(/^\[\]/m)
    expect(a.mcpConfigStatus().configured).toBe(true)

    a.removeMcpConfig()
    const afterRemove = readFileSync(patchPath, 'utf8')
    expect(afterRemove).toContain('---')
    expect(afterRemove).toContain('[]')
    expect(extractCordisPatchBlock(afterRemove)).toBeNull()
  })

  it('guards against duplicate unmanaged agent-switch entries and duplicate markers', () => {
    const patchPath = join(dshHome, 'cordis.patch.yml')
    const a = createDeepSeekHarnessAdapter({ home: dshHome })

    const unmanaged = [
      '- insert:',
      '    - id: mcp-agent-switch',
      '      name: "@deepseek-ai/dsh-mcp-client"',
      '      config:',
      '        serverName: "agent-switch"',
      '        command: "node"',
      '        args: ["old.js"]',
      ''
    ].join('\n')
    writeFileSync(patchPath, unmanaged, 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/unmanaged agent-switch entry/)

    const dupMarkers = [
      '# agent-switch:start',
      '- insert: []',
      '# agent-switch:end',
      '# agent-switch:start',
      '- insert: []',
      '# agent-switch:end',
      ''
    ].join('\n')
    writeFileSync(patchPath, dupMarkers, 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/duplicate agent-switch marker/)
    const status = a.mcpConfigStatus()
    expect(status.configured).toBe(false)
    expect(status.needsRepair).toBe(true)
  })

  it('preserves user entries including !!js expressions and rejects invalid YAML structure', () => {
    const patchPath = join(dshHome, 'cordis.patch.yml')
    const a = createDeepSeekHarnessAdapter({ home: dshHome })

    writeFileSync(patchPath, 'not_a_list: true\n', 'utf8')
    expect(() => a.planMcpConfig(root, CFG)).toThrow(/not a standard YAML patch array/)

    const userYaml = [
      '# machine patches',
      '- insert:',
      '    - id: mcp-github',
      '      name: "@deepseek-ai/dsh-mcp-client"',
      '      config:',
      '        serverName: github',
      '        transport: stdio',
      '        command: npx',
      '        env:',
      '          GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN',
      ''
    ].join('\n')
    writeFileSync(patchPath, userYaml, 'utf8')

    applyWrite(a.planMcpConfig(root, CFG))
    const combined = readFileSync(patchPath, 'utf8')
    expect(combined).toContain('GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN')
    expect(combined).toContain('serverName: "agent-switch"')

    // Removal with projectId keeps global server intact
    a.removeMcpConfig(root, '2363e5c4-a254-4888-ba88-1e7abe25b3cb')
    expect(a.mcpConfigStatus().configured).toBe(true)

    // Full removal preserves user !!js entry verbatim
    a.removeMcpConfig()
    const afterRemove = readFileSync(patchPath, 'utf8')
    expect(afterRemove).toContain('GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN')
    expect(extractCordisPatchBlock(afterRemove)).toBeNull()
  })

  it('emits [] when removing the only entry so DSH boot validation never sees an empty file', () => {
    const patchPath = join(dshHome, 'cordis.patch.yml')
    const a = createDeepSeekHarnessAdapter({ home: dshHome })
    writeFileSync(patchPath, '# keep comment\n[]\n', 'utf8')
    applyWrite(a.planMcpConfig(root, CFG))
    a.removeMcpConfig()

    const after = readFileSync(patchPath, 'utf8')
    expect(after).toBe('# keep comment\n[]\n')
    expect(
      removeCordisPatchBlock(
        upsertCordisPatchBlock('', '# agent-switch:start\n- insert: []\n# agent-switch:end')
      )
    ).toBe('[]\n')
  })

  it('merges shared AGENTS.md rules file preserving user content', () => {
    const a = createDeepSeekHarnessAdapter({ home: dshHome })
    const agentsPath = join(root, 'AGENTS.md')
    writeFileSync(agentsPath, '# Existing DSH Rules\n', 'utf8')
    const f = a.rulesFile(root)
    expect(f.path).toBe(agentsPath)
    expect(f.content).toContain('# Existing DSH Rules')
    expect(f.content).toContain(RULES_START_MARKER)
    expect(hasManagedRules(f.content)).toBe(true)
  })
})
