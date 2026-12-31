/**
 * Backup / restore (guide §15.5): `VACUUM INTO` snapshots into
 * userData/backups; restore checks integrity, stops monitors, snapshots the
 * live DB, swaps the file, reopens services (rolling back automatically if
 * reopen fails), and restarts monitors.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, ipcMain, shell } from 'electron'
import { createDatabase, type Db } from '@agent-switch/database'
import { appError, BackupDeleteSchema } from '@agent-switch/shared'
import { z } from 'zod'
import { closeServices, db, setHandle } from './services'
import { restartMonitors, stopMonitors } from './files'
import { isImportRunning } from './conversations'

const BACKUP_NAME_RE = /^(?:agent-switch|cross-agent-sync|pre-restore)-[A-Za-z0-9._-]+\.db$/
const MAX_AUTO_BACKUPS = 15
const MAX_PRE_RESTORE_BACKUPS = 10

const dbPath = (): string => join(app.getPath('userData'), 'agent-switch.db')
const backupsDir = (): string => join(app.getPath('userData'), 'backups')

export interface BackupEntry {
  name: string
  file: string
  sizeBytes: number
  mtimeMs: number
}

function resolveBackupPath(name: string): string {
  if (basename(name) !== name || name.includes('..') || !BACKUP_NAME_RE.test(name)) {
    throw appError('INVALID_INPUT', '无效的备份文件名')
  }
  const dir = backupsDir()
  const full = join(dir, name)
  if (!resolve(full).startsWith(resolve(dir) + sep)) {
    throw appError('INVALID_INPUT', '无效的备份路径')
  }
  return full
}

function pruneOldBackups(prefix: string, keep: number): void {
  const dir = backupsDir()
  if (!existsSync(dir)) return
  const matched = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
    .map((name) => {
      try {
        const st = statSync(join(dir, name))
        return { name, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
    .filter((item): item is { name: string; mtimeMs: number } => item !== null)
    .sort((a, b) =>
      b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)
    )

  for (const stale of matched.slice(keep)) {
    try {
      unlinkSync(join(dir, stale.name))
    } catch {
      /* best-effort prune */
    }
  }
}

function verifySqliteQuickCheck(filePath: string): boolean {
  let conn: DatabaseSync | null = null
  try {
    conn = new DatabaseSync(filePath, { readOnly: true })
    const row = conn.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
    return row?.quick_check === 'ok'
  } catch {
    return false
  } finally {
    try {
      conn?.close()
    } catch {
      /* ignore close errors */
    }
  }
}

function removeSidecars(target: string): void {
  for (const suffix of ['-wal', '-shm']) {
    try {
      if (existsSync(`${target}${suffix}`)) unlinkSync(`${target}${suffix}`)
    } catch {
      /* ignore */
    }
  }
}

export function backupNow(): { file: string } {
  const dir = backupsDir()
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `agent-switch-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
  db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  pruneOldBackups('agent-switch-', MAX_AUTO_BACKUPS)
  return { file }
}

export function listBackups(): BackupEntry[] {
  const dir = backupsDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => BACKUP_NAME_RE.test(f))
    .map((name) => {
      const file = join(dir, name)
      try {
        const st = statSync(file)
        return { name, file, sizeBytes: st.size, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
    .filter((item): item is BackupEntry => item !== null)
    .sort((a, b) =>
      b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)
    )
}

export function deleteBackup(name: string): { deleted: string } {
  const src = resolveBackupPath(name)
  if (!existsSync(src)) {
    throw appError('INVALID_INPUT', `找不到备份文件：${name}`)
  }
  unlinkSync(src)
  return { deleted: name }
}

export async function openBackupDir(): Promise<{ opened: boolean; dir: string }> {
  const dir = backupsDir()
  mkdirSync(dir, { recursive: true })
  const errMsg = await shell.openPath(dir)
  return { opened: errMsg === '', dir }
}

export async function restoreBackup(name: string): Promise<{ restoredFrom: string }> {
  if (isImportRunning()) {
    throw appError('INVALID_INPUT', '正在同步聊天记录，请稍后再恢复备份')
  }
  const src = resolveBackupPath(name)
  if (!existsSync(src)) {
    throw appError('INVALID_INPUT', `找不到备份文件：${name}`)
  }
  if (!verifySqliteQuickCheck(src)) {
    throw appError('INVALID_INPUT', '备份文件已损坏或无法读取，已取消恢复')
  }

  const dir = backupsDir()
  const target = dbPath()
  let preFile: string | null = null

  if (existsSync(target)) {
    // Safety snapshot of the current DB (including WAL pages) before overwriting it
    mkdirSync(dir, { recursive: true })
    preFile = join(dir, `pre-restore-${Date.now()}.db`)
    try {
      db().exec(`VACUUM INTO '${preFile.replace(/'/g, "''")}'`)
    } catch {
      copyFileSync(target, preFile)
    }
    pruneOldBackups('pre-restore-', MAX_PRE_RESTORE_BACKUPS)
  }

  await stopMonitors()
  closeServices()
  removeSidecars(target)

  try {
    copyFileSync(src, target)
    const nextDb = createDatabase(target)
    const check = nextDb.get<{ quick_check?: string }>('PRAGMA quick_check')
    if (check?.quick_check !== 'ok') {
      nextDb.close()
      throw new Error('恢复后的数据库校验未通过')
    }
    setHandle(nextDb)
  } catch (err) {
    // Roll back to safety copy so handle is never left null
    if (preFile && existsSync(preFile)) {
      try {
        removeSidecars(target)
        copyFileSync(preFile, target)
        setHandle(createDatabase(target))
      } catch (rollbackErr) {
        console.error('[data] rollback failed:', rollbackErr)
      }
    }
    void restartMonitors((): Db => db())
    const msg = err instanceof Error ? err.message : String(err)
    throw appError('DATABASE_ERROR', `恢复备份失败，已保留原数据：${msg}`)
  }

  void restartMonitors((): Db => db())
  return { restoredFrom: name }
}

const RestoreSchema = z.object({ name: z.string().min(1).max(200) })

function errorEnvelope(e: unknown): { ok: false; error: { code: string; message: string } } {
  if (e && typeof e === 'object' && 'code' in e && 'message' in e) {
    const ae = e as { code: string; message: string }
    return { ok: false, error: { code: ae.code, message: ae.message } }
  }
  if (e instanceof Error && e.name === 'ZodError') {
    return { ok: false, error: { code: 'INVALID_INPUT', message: '请求参数格式不正确' } }
  }
  return {
    ok: false,
    error: { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) }
  }
}

export function registerDataIpc(): void {
  ipcMain.handle('data:backup', () => {
    try {
      return { ok: true, data: backupNow() }
    } catch (e) {
      return errorEnvelope(e)
    }
  })
  ipcMain.handle('data:listBackups', () => {
    try {
      return { ok: true, data: listBackups() }
    } catch (e) {
      return errorEnvelope(e)
    }
  })
  ipcMain.handle('data:restore', async (_e, raw: { name?: string }) => {
    try {
      const { name } = RestoreSchema.parse({ name: raw?.name })
      return { ok: true, data: await restoreBackup(name) }
    } catch (e) {
      return errorEnvelope(e)
    }
  })
  ipcMain.handle('data:deleteBackup', (_e, raw: { name?: string }) => {
    try {
      const { name } = BackupDeleteSchema.parse({ name: raw?.name })
      return { ok: true, data: deleteBackup(name) }
    } catch (e) {
      return errorEnvelope(e)
    }
  })
  ipcMain.handle('data:openBackupDir', async () => {
    try {
      return { ok: true, data: await openBackupDir() }
    } catch (e) {
      return errorEnvelope(e)
    }
  })
}
