/**
 * One-time runtime migration from pre-1.0 `@cross-agent-sync/desktop` userData
 * into `@agent-switch/desktop`. Runs safely on startup when `agent-switch.db`
 * does not exist yet and never modifies or deletes the legacy folder.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { renameWithRetry } from '@agent-switch/adapter-common'

export interface MigrationResult {
  migratedDb: boolean
  migratedPrefs: boolean
  migratedBackups: number
}

function makeTempPath(targetPath: string): string {
  const nonce = Math.random().toString(36).slice(2, 8)
  return `${targetPath}.tmp-${process.pid}-${Date.now()}-${nonce}`
}

function cleanupTemp(tmpPath: string): void {
  try {
    if (existsSync(tmpPath)) unlinkSync(tmpPath)
  } catch {
    /* ignore cleanup failure */
  }
}

function atomicCopyFile(src: string, dest: string): void {
  const tmp = makeTempPath(dest)
  try {
    copyFileSync(src, tmp)
    renameWithRetry(tmp, dest)
  } catch (err) {
    cleanupTemp(tmp)
    throw err
  }
}

export function migrateLegacyUserData(
  targetUserDataDir: string,
  legacyAppDataRoot: string
): MigrationResult {
  const result: MigrationResult = {
    migratedDb: false,
    migratedPrefs: false,
    migratedBackups: 0
  }

  const targetDb = join(targetUserDataDir, 'agent-switch.db')
  if (existsSync(targetDb)) return result

  const legacyDir = join(legacyAppDataRoot, '@cross-agent-sync', 'desktop')
  const legacyDb = join(legacyDir, 'cross-agent-sync.db')
  if (!existsSync(legacyDb)) return result

  mkdirSync(targetUserDataDir, { recursive: true })

  // Probe & consolidate WAL pages cleanly via read-only VACUUM INTO a temp file;
  // fall back to atomic file copy + sidecars when read-only vacuum is unavailable.
  let vacuumed = false
  const tmpDb = makeTempPath(targetDb)
  try {
    const src = new DatabaseSync(legacyDb, { readOnly: true })
    try {
      src.exec('PRAGMA busy_timeout = 5000')
      src.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`)
      renameWithRetry(tmpDb, targetDb)
      vacuumed = true
    } finally {
      src.close()
    }
  } catch {
    cleanupTemp(tmpDb)
  }

  if (!vacuumed) {
    atomicCopyFile(legacyDb, targetDb)
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${legacyDb}${suffix}`
      if (existsSync(sidecar)) {
        try {
          atomicCopyFile(sidecar, `${targetDb}${suffix}`)
        } catch {
          /* ignore sidecar copy errors */
        }
      }
    }
  }
  result.migratedDb = true

  const legacyPrefs = join(legacyDir, 'app-prefs.json')
  const targetPrefs = join(targetUserDataDir, 'app-prefs.json')
  if (existsSync(legacyPrefs) && !existsSync(targetPrefs)) {
    try {
      atomicCopyFile(legacyPrefs, targetPrefs)
      result.migratedPrefs = true
    } catch {
      /* ignore */
    }
  }

  const legacyBackupsDir = join(legacyDir, 'backups')
  const targetBackupsDir = join(targetUserDataDir, 'backups')
  if (existsSync(legacyBackupsDir)) {
    mkdirSync(targetBackupsDir, { recursive: true })
    for (const entry of readdirSync(legacyBackupsDir)) {
      if (!entry.endsWith('.db')) continue
      const dest = join(targetBackupsDir, entry)
      if (existsSync(dest)) continue
      try {
        atomicCopyFile(join(legacyBackupsDir, entry), dest)
        result.migratedBackups += 1
      } catch {
        /* ignore */
      }
    }
  }

  return result
}
