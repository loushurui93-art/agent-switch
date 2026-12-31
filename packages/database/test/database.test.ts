import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createDatabase, type Db } from '../src/client'

function makeDb(): Db {
  return createDatabase(':memory:')
}

describe('database', () => {
  it('migrates and enforces foreign keys, busy timeout and perf pragmas', () => {
    const db = makeDb()
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
    expect(db.get('PRAGMA busy_timeout')).toEqual({ timeout: 5000 })
    expect(db.get('PRAGMA temp_store')).toEqual({ temp_store: 2 })
    expect(db.get('PRAGMA cache_size')).toEqual({ cache_size: -16000 })
    db.close()
  })

  it('applies migrations idempotently', () => {
    const db = makeDb()
    const tags = db.all<{ tag: string }>('SELECT tag FROM schema_migrations ORDER BY tag')
    expect(tags.length).toBeGreaterThanOrEqual(7)
    expect(tags.map((t) => t.tag)).toContain('0006_v11_indexes_and_memory.sql')
    const convCols = db
      .all<{ name: string }>('PRAGMA table_info(conversations)')
      .map((c) => c.name)
    expect(convCols).toContain('cwd')
    expect(convCols).toContain('updated_at')
    const decCols = db
      .all<{ name: string }>('PRAGMA table_info(decisions)')
      .map((c) => c.name)
    expect(decCols).toContain('status')
    const memCols = db
      .all<{ name: string }>('PRAGMA table_info(user_memories)')
      .map((c) => c.name)
    expect(memCols).toEqual(
      expect.arrayContaining(['id', 'category', 'content', 'enabled', 'sort_order'])
    )
    const indexes = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .map((r) => r.name)
    expect(indexes).toEqual(
      expect.arrayContaining([
        'decisions_project_status_idx',
        'tasks_project_status_idx',
        'handoffs_project_created_idx',
        'file_events_project_ts_idx',
        'conversations_project_updated_idx',
        'conversations_agent_updated_idx',
        'conversations_external_idx',
        'messages_conv_seq_idx',
        'messages_conv_ts_idx',
        'sync_states_project_kind_idx',
        'audit_project_created_idx'
      ])
    )
    db.close()
  })

  it('upgrades a v0005 database cleanly to v0006', () => {
    const dir = mkdtempSync(join(tmpdir(), 'as-db-mig-'))
    const dbFile = join(dir, 'upgrade.db')
    try {
      const sqlite = new DatabaseSync(dbFile)
      sqlite.exec(
        'CREATE TABLE schema_migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'
      )
      const migDir = join(import.meta.dirname, '..', 'migrations')
      const preFiles = readdirSync(migDir)
        .filter((f) => f.endsWith('.sql') && f < '0006')
        .sort()
      for (const file of preFiles) {
        const sql = readFileSync(join(migDir, file), 'utf8')
        for (const stmt of sql
          .split('--> statement-breakpoint')
          .map((s) => s.trim())
          .filter(Boolean)) {
          sqlite.exec(stmt)
        }
        sqlite
          .prepare('INSERT INTO schema_migrations (tag, applied_at) VALUES (?, ?)')
          .run(file, '2026-01-01T00:00:00.000Z')
      }
      sqlite
        .prepare(
          'INSERT INTO decisions (id, project_id, title, decided_at, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run('d_old', 'p1', 'Legacy decision', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      sqlite.close()

      const upgraded = createDatabase(dbFile)
      const row = upgraded.get<{ status: string }>(
        'SELECT status FROM decisions WHERE id = ?',
        ['d_old']
      )
      expect(row?.status).toBe('active')
      expect(upgraded.all('SELECT * FROM user_memories')).toEqual([])
      upgraded.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports nested transactions via SAVEPOINT', () => {
    const db = makeDb()
    const now = new Date().toISOString()
    db.transaction(() => {
      db.run(
        'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        ['outer', 'outer', 'C:/outer', now, now]
      )
      try {
        db.transaction(() => {
          db.run(
            'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
            ['inner_fail', 'inner_fail', 'C:/inner_fail', now, now]
          )
          throw new Error('inner boom')
        })
      } catch {
        // swallowed: only inner savepoint should roll back
      }
      db.transaction(() => {
        db.run(
          'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          ['inner_ok', 'inner_ok', 'C:/inner_ok', now, now]
        )
      })
    })
    expect(db.get('SELECT 1 FROM projects WHERE id = ?', ['outer'])).toBeDefined()
    expect(db.get('SELECT 1 FROM projects WHERE id = ?', ['inner_ok'])).toBeDefined()
    expect(db.get('SELECT 1 FROM projects WHERE id = ?', ['inner_fail'])).toBeUndefined()

    // Outer rollback rolls back committed inner savepoint too
    expect(() =>
      db.transaction(() => {
        db.transaction(() => {
          db.run(
            'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
            ['outer_fail_inner', 'x', 'C:/x', now, now]
          )
        })
        throw new Error('outer boom')
      })
    ).toThrow('outer boom')
    expect(
      db.get('SELECT 1 FROM projects WHERE id = ?', ['outer_fail_inner'])
    ).toBeUndefined()
    db.close()
  })

  it('inserts and reads a project with aliased columns', () => {
    const db = makeDb()
    const now = new Date().toISOString()
    db.run(
      'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['p1', 'demo', 'C:/tmp/demo', now, now]
    )
    const row = db.get<{ name: string; rootPath: string }>(
      'SELECT name, root_path AS "rootPath" FROM projects WHERE id = ?',
      ['p1']
    )
    expect(row?.name).toBe('demo')
    expect(row?.rootPath).toBe('C:/tmp/demo')
    db.close()
  })

  it('rolls back a failed transaction', () => {
    const db = makeDb()
    const now = new Date().toISOString()
    expect(() =>
      db.transaction(() => {
        db.run(
          'INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          ['p2', 'a', 'C:/a', now, now]
        )
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(db.get('SELECT 1 FROM projects WHERE id = ?', ['p2'])).toBeUndefined()
    db.close()
  })
})
