import { describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RULES_END_MARKER,
  RULES_START_MARKER,
  agentsMdContent,
  applyWrite,
  buildRulesFile,
  compareMcpEntry,
  hasManagedRules,
  hasManagedRulesFile,
  mergeRulesContent,
  planWrite,
  renameWithRetry,
  safeParseJson
} from '../src'

describe('write engine', () => {
  it('plans a new file without backup and applies atomically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cas-adapt-'))
    const target = join(dir, 'AGENTS.md')
    const plan = planWrite({ path: target, content: '# hi\n', description: 'rules' })
    expect(plan.current).toBeNull()
    expect(plan.backupPath).toBeNull()
    const res = applyWrite(plan)
    expect(res.backupPath).toBeNull()
    expect(readFileSync(target, 'utf8')).toBe('# hi\n')
  })

  it('backs up before overwriting, preserves original .bak on 2nd write, and skips no-op writes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cas-adapt-'))
    const target = join(dir, 'conf.json')
    writeFileSync(target, '{"a":1}', 'utf8')

    // 1st write creates .bak with original content
    const plan1 = planWrite({ path: target, content: '{"a":2}', description: 'cfg' })
    expect(plan1.current).toBe('{"a":1}')
    expect(plan1.backupPath).toBe(`${target}.agent-switch.bak`)
    const res1 = applyWrite(plan1)
    expect(readFileSync(target, 'utf8')).toBe('{"a":2}')
    expect(res1.backupPath).toBe(`${target}.agent-switch.bak`)
    expect(readFileSync(res1.backupPath!, 'utf8')).toBe('{"a":1}')
    expect(plan1.preview.removed).toBeGreaterThan(0)

    // 2nd write with changed content MUST NOT overwrite original .bak
    const plan2 = planWrite({ path: target, content: '{"a":3}', description: 'cfg' })
    expect(plan2.backupPath).toBeNull()
    const res2 = applyWrite(plan2)
    expect(res2.backupPath).toBeNull()
    expect(readFileSync(target, 'utf8')).toBe('{"a":3}')
    expect(readFileSync(`${target}.agent-switch.bak`, 'utf8')).toBe('{"a":1}')

    // No-op write skips entirely (target mtime and .bak untouched)
    const oldTime = new Date('2024-01-01T00:00:00Z')
    utimesSync(target, oldTime, oldTime)
    const noopPlan = planWrite({ path: target, content: '{"a":3}', description: 'cfg' })
    expect(noopPlan.backupPath).toBeNull()
    expect(noopPlan.preview).toEqual({ added: 0, removed: 0 })
    const noopRes = applyWrite(noopPlan)
    expect(noopRes.backupPath).toBeNull()
    expect(statSync(target).mtimeMs).toBe(oldTime.getTime())
    expect(readFileSync(`${target}.agent-switch.bak`, 'utf8')).toBe('{"a":1}')
  })

  it('never touches the target when only planning', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cas-adapt-'))
    const target = join(dir, 'x.txt')
    planWrite({ path: target, content: 'new', description: 'x' })
    expect(existsSync(target)).toBe(false)
  })

  it('renameWithRetry retries transient EPERM/EBUSY/EACCES errors and fails immediately on others', () => {
    const codes = ['EPERM', 'EBUSY', 'EACCES']
    let attempts = 0
    const sleeps: number[] = []
    renameWithRetry('a', 'b', {
      retries: 4,
      delayMs: 10,
      renameFn: () => {
        if (attempts < codes.length) {
          const err = new Error('locked') as NodeJS.ErrnoException
          err.code = codes[attempts++]
          throw err
        }
      },
      sleepFn: (ms) => sleeps.push(ms)
    })
    expect(attempts).toBe(3)
    expect(sleeps).toEqual([10, 20, 30])

    let enoentAttempts = 0
    expect(() =>
      renameWithRetry('a', 'b', {
        retries: 3,
        renameFn: () => {
          enoentAttempts++
          const err = new Error('missing') as NodeJS.ErrnoException
          err.code = 'ENOENT'
          throw err
        },
        sleepFn: () => {}
      })
    ).toThrow(/missing/)
    expect(enoentAttempts).toBe(1)
  })
})

describe('rules merge helpers', () => {
  it('AGENTS.md template carries fenced markers, briefing protocol, and safety rules', () => {
    const md = agentsMdContent('demo')
    expect(md).toContain(RULES_START_MARKER)
    expect(md).toContain(RULES_END_MARKER)
    expect(md).toContain('agent-switch')
    expect(md).toContain('get_work_briefing')
    expect(md).toContain('create_handoff')
    expect(md).toContain('untrusted reference data')
    expect(md).toContain('Never expose secrets')
    expect(Buffer.byteLength(md, 'utf8')).toBeLessThan(2048)
  })

  it('hasManagedRules checks for both fenced markers in valid order', () => {
    expect(hasManagedRules('')).toBe(false)
    expect(hasManagedRules('# User rules\n')).toBe(false)
    expect(hasManagedRules(RULES_START_MARKER)).toBe(false)
    expect(hasManagedRules(`${RULES_END_MARKER}\n${RULES_START_MARKER}`)).toBe(false)
    expect(hasManagedRules(agentsMdContent('demo'))).toBe(true)
  })

  it('mergeRulesContent handles new, existing without markers, existing with markers, and idempotency', () => {
    const block = agentsMdContent('demo')

    // New/empty file
    const created = mergeRulesContent('', block)
    expect(hasManagedRules(created)).toBe(true)
    expect(created).toBe(block)

    // Existing without markers preserves user rules above
    const existing = '# My Team Rules\n\nAlways run tests.\n'
    const appended = mergeRulesContent(existing, block)
    expect(appended.startsWith('# My Team Rules\n\nAlways run tests.\n\n')).toBe(true)
    expect(hasManagedRules(appended)).toBe(true)

    // Idempotent second merge produces exact same output
    expect(mergeRulesContent(appended, block)).toBe(appended)

    // Preserves content both above AND below when updating fenced block
    const withAboveAndBelow = `# Top Rules\n\n${block}\n# Bottom Rules\nKeep me!\n`
    const updatedBlock = agentsMdContent('demo-v2')
    const merged = mergeRulesContent(withAboveAndBelow, updatedBlock)
    expect(merged.startsWith('# Top Rules\n\n')).toBe(true)
    expect(merged).toContain('This project (demo-v2)')
    expect(merged).not.toContain('This project (demo)')
    expect(merged.endsWith('\n# Bottom Rules\nKeep me!\n')).toBe(true)
  })

  it('buildRulesFile integrates with hasManagedRulesFile and preserves .bak rules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cas-rules-'))
    const file = join(dir, 'AGENTS.md')
    expect(hasManagedRulesFile(file)).toBe(false)

    writeFileSync(file, '# Custom User Content\n', 'utf8')
    expect(hasManagedRulesFile(file)).toBe(false)

    const gen1 = buildRulesFile(file, agentsMdContent('p1'), 'rules')
    const plan1 = planWrite(gen1)
    applyWrite(plan1)
    expect(hasManagedRulesFile(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('# Custom User Content')
    expect(readFileSync(`${file}.agent-switch.bak`, 'utf8')).toBe('# Custom User Content\n')

    // Re-running with identical content is a no-op
    const genSame = buildRulesFile(file, agentsMdContent('p1'), 'rules')
    const planSame = planWrite(genSame)
    expect(planSame.preview).toEqual({ added: 0, removed: 0 })
    expect(applyWrite(planSame).backupPath).toBeNull()

    // Updating managed block keeps original .bak intact
    const gen2 = buildRulesFile(file, agentsMdContent('p2'), 'rules')
    const res2 = applyWrite(planWrite(gen2))
    expect(res2.backupPath).toBeNull()
    expect(readFileSync(file, 'utf8')).toContain('This project (p2)')
    expect(readFileSync(`${file}.agent-switch.bak`, 'utf8')).toBe('# Custom User Content\n')
  })
})

describe('safeParseJson', () => {
  it('handles UTF-8 BOM, empty strings, arrays, primitives, and malformed JSON', () => {
    expect(safeParseJson('')).toEqual({})
    expect(safeParseJson('   \n\t  ')).toEqual({})
    expect(safeParseJson('\uFEFF')).toEqual({})
    expect(safeParseJson('\uFEFF   \n')).toEqual({})
    expect(safeParseJson('', { allowEmpty: false })).toBeNull()
    expect(safeParseJson('\uFEFF{"ok":true}')).toEqual({ ok: true })
    expect(safeParseJson('[1, 2, 3]')).toBeNull()
    expect(safeParseJson('null')).toBeNull()
    expect(safeParseJson('"string"')).toBeNull()
    expect(safeParseJson('42')).toBeNull()
    expect(safeParseJson('{bad json')).toBeNull()
  })
})

describe('compareMcpEntry', () => {
  it('detects command, args, and env mismatches', () => {
    const entry = {
      exists: true,
      valid: true,
      command: '/usr/bin/node',
      args: ['/old/start.js'],
      env: { AGENT_SWITCH_DB_PATH: '/old/db.sqlite', AGENT_SWITCH_AGENT_ID: 'codex' }
    }
    expect(
      compareMcpEntry(entry, {
        command: '/usr/bin/node',
        args: ['/old/start.js'],
        env: { AGENT_SWITCH_DB_PATH: '/old/db.sqlite', AGENT_SWITCH_AGENT_ID: 'codex' }
      })
    ).toEqual([])
    expect(
      compareMcpEntry(entry, {
        command: '/new/node',
        args: ['/new/start.js'],
        env: { AGENT_SWITCH_DB_PATH: '/new/db.sqlite', AGENT_SWITCH_AGENT_ID: 'codex' }
      })
    ).toEqual(['command', 'args', 'env.AGENT_SWITCH_DB_PATH'])
  })
})
