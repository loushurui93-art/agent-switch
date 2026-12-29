/**
 * One-time runtime migration from pre-1.0 `@cross-agent-sync/desktop` userData
 * into `@agent-switch/desktop`. Runs safely on startup when `agent-switch.db`
 * does not exist yet and never deletes the legacy folder.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface MigrationResult {
  migratedDb: boolean
  migratedPrefs: boolean
  migratedBackups: number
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

  // Consolidate WAL pages cleanly via VACUUM INTO; fall back to copying db + sidecars.
  let vacuumed = false
  try {
    const src = new DatabaseSync(legacyDb)
    try {
      src.exec('PRAGMA busy_timeout = 5000')
      src.exec(`VACUUM INTO '${targetDb.replace(/'/g, "''")}'`)
      vacuumed = true
    } finally {
      src.close()
    }
  } catch {
    /* fall back to file copy below */
  }

  if (!vacuumed) {
    copyFileSync(legacyDb, targetDb)
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${legacyDb}${suffix}`
      if (existsSync(sidecar)) {
        try {
          copyFileSync(sidecar, `${targetDb}${suffix}`)
        } catch {
          /* ignore */
        }
      }
    }
  }
  result.migratedDb = true

  const legacyPrefs = join(legacyDir, 'app-prefs.json')
  const targetPrefs = join(targetUserDataDir, 'app-prefs.json')
  if (existsSync(legacyPrefs) && !existsSync(targetPrefs)) {
    try {
      copyFileSync(legacyPrefs, targetPrefs)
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
        copyFileSync(join(legacyBackupsDir, entry), dest)
        result.migratedBackups += 1
      } catch {
        /* ignore */
      }
    }
  }

  return result
}
