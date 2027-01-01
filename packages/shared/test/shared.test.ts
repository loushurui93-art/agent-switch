import { describe, expect, it } from 'vitest'
import {
  AGENT_KINDS,
  AgentIdOnlySchema,
  AgentKindSchema,
  appError,
  BackupDeleteSchema,
  ClipboardWriteSchema,
  ConversationResumePackSchema,
  DECISION_STATUSES,
  DecisionStatusUpdateSchema,
  DoctorFixSchema,
  nowIso,
  PrefsSaveSchema,
  QuickRelaySchema,
  TASK_STATUSES,
  USER_MEMORY_CATEGORIES,
  UserMemoryDeleteSchema,
  UserMemorySaveSchema
} from '../src/index'

describe('shared', () => {
  it('exposes the task status set from the guide', () => {
    expect(TASK_STATUSES).toEqual([
      'todo',
      'in_progress',
      'blocked',
      'done',
      'cancelled'
    ])
  })

  it('appError carries code, message and retryability', () => {
    const e = appError('PROJECT_NOT_FOUND', 'no such project')
    expect(e.code).toBe('PROJECT_NOT_FOUND')
    expect(e.retryable).toBe(false)
  })

  it('nowIso returns a parseable UTC timestamp', () => {
    const ts = nowIso()
    expect(ts.endsWith('Z')).toBe(true)
    expect(new Date(ts).toISOString()).toBe(ts) // round-trips exactly
  })

  it('validates v1.1.0 contracts and extended schemas', () => {
    expect(USER_MEMORY_CATEGORIES).toEqual([
      'coding',
      'communication',
      'tools',
      'workflow',
      'other'
    ])
    expect(DECISION_STATUSES).toEqual(['active', 'superseded'])

    expect(
      DecisionStatusUpdateSchema.parse({
        projectId: 'p1',
        id: 'd1',
        status: 'superseded'
      })
    ).toEqual({ projectId: 'p1', id: 'd1', status: 'superseded' })
    expect(() =>
      DecisionStatusUpdateSchema.parse({
        projectId: 'p1',
        id: 'd1',
        status: 'invalid'
      })
    ).toThrow()

    expect(
      UserMemorySaveSchema.parse({
        category: 'coding',
        key: 'style',
        title: 'Comments',
        content: 'Prefer concise comments',
        enabled: true
      })
    ).toMatchObject({ category: 'coding', content: 'Prefer concise comments' })
    expect(UserMemoryDeleteSchema.parse({ id: 'm1' })).toEqual({ id: 'm1' })

    expect(AGENT_KINDS).toContain('kimi-code')
    expect(AgentKindSchema.parse('kimi-code')).toBe('kimi-code')
    expect(AgentIdOnlySchema.parse({ agentId: 'kimi-code' })).toEqual({
      agentId: 'kimi-code'
    })
    expect(AgentIdOnlySchema.parse({ agentId: 'codex' })).toEqual({
      agentId: 'codex'
    })
    expect(DoctorFixSchema.parse({ checkId: 'mcp', agentId: 'zcode' })).toEqual({
      checkId: 'mcp',
      agentId: 'zcode'
    })
    expect(ClipboardWriteSchema.parse({ text: 'hello' })).toEqual({ text: 'hello' })
    expect(BackupDeleteSchema.parse({ name: 'agent-switch-2026.db' })).toEqual({
      name: 'agent-switch-2026.db'
    })

    expect(PrefsSaveSchema.parse({ launchAtLogin: true })).toEqual({
      launchAtLogin: true
    })
    expect(QuickRelaySchema.parse({ copyToClipboard: false })).toEqual({
      copyToClipboard: false
    })
    expect(
      ConversationResumePackSchema.parse({
        conversationId: 'c1',
        targetAgent: 'claude-code'
      })
    ).toMatchObject({ conversationId: 'c1', targetAgent: 'claude-code' })
  })
})
