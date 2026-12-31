/**
 * Database bootstrap over Node's built-in `node:sqlite` — zero native
 * addons, identical behaviour under system Node (tests, CLI) and Electron
 * (both verified on Node 24 / Electron 44). Migrations are plain SQL files
 * in `migrations/`, applied in order and tracked in `schema_migrations`
 * (guide §7.3: FKs on, transactional writes, migration-managed schema).
 */

import { DatabaseSync, type SQLInputValue, type StatementResultingChanges, type StatementSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nowIso } from '@agent-switch/shared'

/**
 * Locate the SQL migrations folder across runtime layouts by probing
 * upwards from this module (bundle depth varies: `src/`, `out/main/`,
 * `dist/`, packaged resources):
 *   <pkg>/src/..          → <pkg>/migrations            (source/vitest)
 *   <root>/…/out|dist     → <root>/packages/database/migrations (bundles)
 *   resourcesPath         → migrations/                 (packaged app)
 */
function findMigrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates: string[] = [join(here, '..', 'migrations'), join(here, 'migrations')]
  let dir = here
  for (let i = 0; i < 8; i++) {
    dir = dirname(dir)
    candidates.push(join(dir, 'packages', 'database', 'migrations'))
  }
  if (
    typeof process !== 'undefined' &&
    (process as unknown as { resourcesPath?: string }).resourcesPath
  ) {
    candidates.push(
      join((process as unknown as { resourcesPath: string }).resourcesPath, 'migrations')
    )
  }
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new Error(`migrations folder not found in any of: ${candidates.join(', ')}`)
}

export interface Db {
  all<T = Record<string, unknown>>(sql: string, params?: SQLInputValue[]): T[]
  get<T = Record<string, unknown>>(sql: string, params?: SQLInputValue[]): T | undefined
  run(sql: string, params?: SQLInputValue[]): StatementResultingChanges
  exec(sql: string): void
  /** Run `fn` inside a transaction; rolls back on throw. */
  transaction<T>(fn: () => T): T
  close(): void
}

const MAX_STMT_CACHE = 128

export function createDatabase(path: string): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true })
  }
  const sqlite = new DatabaseSync(path)
  sqlite.exec('PRAGMA journal_mode = WAL')
  sqlite.exec('PRAGMA busy_timeout = 5000')
  sqlite.exec('PRAGMA synchronous = NORMAL')
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec('PRAGMA temp_store = MEMORY')
  sqlite.exec('PRAGMA cache_size = -16000')

  const stmtCache = new Map<string, StatementSync>()
  const prepare = (sql: string): StatementSync => {
    const cached = stmtCache.get(sql)
    if (cached) {
      // Refresh insertion order for lightweight LRU eviction
      stmtCache.delete(sql)
      stmtCache.set(sql, cached)
      return cached
    }
    const stmt = sqlite.prepare(sql)
    if (stmtCache.size >= MAX_STMT_CACHE) {
      const oldest = stmtCache.keys().next().value
      if (oldest !== undefined) stmtCache.delete(oldest)
    }
    stmtCache.set(sql, stmt)
    return stmt
  }

  let txDepth = 0

  const wrap: Db = {
    all<T>(sql: string, params: SQLInputValue[] = []): T[] {
      return prepare(sql).all(...params) as T[]
    },
    get<T>(sql: string, params: SQLInputValue[] = []): T | undefined {
      return prepare(sql).get(...params) as T | undefined
    },
    run(sql: string, params: SQLInputValue[] = []) {
      return prepare(sql).run(...params)
    },
    exec(sql: string): void {
      sqlite.exec(sql)
    },
    transaction<T>(fn: () => T): T {
      const sp = `sp_${txDepth}`
      if (txDepth === 0) {
        sqlite.exec('BEGIN IMMEDIATE')
      } else {
        sqlite.exec(`SAVEPOINT ${sp}`)
      }
      txDepth += 1
      try {
        const out = fn()
        txDepth -= 1
        if (txDepth === 0) {
          sqlite.exec('COMMIT')
        } else {
          sqlite.exec(`RELEASE SAVEPOINT ${sp}`)
        }
        return out
      } catch (e) {
        txDepth -= 1
        try {
          if (txDepth === 0) {
            sqlite.exec('ROLLBACK')
          } else {
            sqlite.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
            sqlite.exec(`RELEASE SAVEPOINT ${sp}`)
          }
        } catch {
          /* already rolled back */
        }
        throw e
      }
    },
    close(): void {
      stmtCache.clear()
      try {
        sqlite.exec('PRAGMA optimize')
      } catch {
        /* ignore optimize errors on close (e.g. read-only handles) */
      }
      sqlite.close()
    }
  }

  migrate(wrap)
  stmtCache.clear()
  return wrap
}

function migrate(db: Db): void {
  const migrationsDir = findMigrationsDir()
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'
  )
  const applied = new Set(
    db.all<{ tag: string }>('SELECT tag FROM schema_migrations').map((r) => r.tag)
  )
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  for (const file of files) {
    if (applied.has(file)) continue
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
    db.transaction(() => {
      for (const stmt of statements) {
        db.exec(stmt)
      }
      db.run('INSERT INTO schema_migrations (tag, applied_at) VALUES (?, ?)', [
        file,
        nowIso()
      ])
    })
  }
}
