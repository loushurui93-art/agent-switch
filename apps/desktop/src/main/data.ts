/**
 * Backup / restore (guide §15.5): `VACUUM INTO` snapshots into
 * userData/backups; restore swaps the database file and reopens services
 * (a pre-restore snapshot is taken automatically).
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { app, ipcMain } from 'electron'
import { createDatabase, type Db } from '@agent-switch/database'
import { appError } from '@agent-switch/shared'
import { z } from 'zod'
import { closeServices, db, setHandle } from './services'
import { restartMonitors } from './files'

const dbPath = (): string => join(app.getPath('userData'), 'agent-switch.db')
const backupsDir = (): string => join(app.getPath('userData'), 'backups')

export function backupNow(): { file: string } {
  const dir = backupsDir()
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `agent-switch-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
  db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  return { file }
}

export function listBackups(): Array<{ name: string; file: string }> {
  const dir = backupsDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(
      (f) =>
        (f.startsWith('agent-switch-') || f.startsWith('cross-agent-sync-')) && f.endsWith('.db')
    )
    .sort()
    .reverse()
    .map((name) => ({ name, file: join(dir, name) }))
}

export function restoreBackup(name: string): { restoredFrom: string } {
  if (
    basename(name) !== name ||
    !/^(?:agent-switch|cross-agent-sync)-[A-Za-z0-9_-]+\.db$/.test(name)
  ) {
    throw appError('INVALID_INPUT', 'invalid backup filename')
  }
  const dir = backupsDir()
  const src = join(dir, name)
  if (!resolve(src).startsWith(resolve(dir) + sep)) {
    throw appError('INVALID_INPUT', 'invalid backup path')
  }
  if (!existsSync(src)) throw appError('INVALID_INPUT', `no backup ${name}`)
  const target = dbPath()
  if (existsSync(target)) {
    // safety snapshot of the current db (including WAL pages) before overwriting it
    mkdirSync(dir, { recursive: true })
    const preFile = join(dir, `pre-restore-${Date.now()}.db`)
    try {
      db().exec(`VACUUM INTO '${preFile.replace(/'/g, "''")}'`)
    } catch {
      copyFileSync(target, preFile)
    }
  }
  closeServices()
  // Remove stale WAL/SHM sidecars so old frames cannot corrupt the restored DB
  for (const suffix of ['-wal', '-shm']) {
    try {
      if (existsSync(`${target}${suffix}`)) unlinkSync(`${target}${suffix}`)
    } catch {
      /* ignore */
    }
  }
  copyFileSync(src, target)
  setHandle(createDatabase(target))
  void restartMonitors((): Db => db())
  return { restoredFrom: name }
}

const RestoreSchema = z.object({ name: z.string().min(1).max(200) })

export function registerDataIpc(): void {
  ipcMain.handle('data:backup', () => {
    try {
      return { ok: true, data: backupNow() }
    } catch (e) {
      return { ok: false, error: { code: 'INTERNAL', message: String(e) } }
    }
  })
  ipcMain.handle('data:listBackups', () => {
    try {
      return { ok: true, data: listBackups() }
    } catch (e) {
      return { ok: false, error: { code: 'INTERNAL', message: String(e) } }
    }
  })
  ipcMain.handle('data:restore', (_e, raw: { name?: string }) => {
    try {
      const { name } = RestoreSchema.parse({ name: raw?.name })
      return { ok: true, data: restoreBackup(name) }
    } catch (e) {
      return {
        ok: false,
        error: {
          code: e instanceof Error && e.name === 'ZodError' ? 'INVALID_INPUT' : 'INTERNAL',
          message: String(e instanceof Error ? e.message : e)
        }
      }
    }
  })
}
