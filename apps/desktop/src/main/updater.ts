/**
 * In-app updates via electron-updater against GitHub Releases. Packaged
 * builds only — `pnpm dev` never checks. electron-builder emits the
 * latest.yml + blockmap alongside the installer on tagged CI builds.
 *
 * Flow: 检查更新 → notify 'available' → user confirms 下载 → background download
 * (with percent) → "重启并安装" (quitAndInstall). All handlers return the
 * standard IpcResult envelope; the renderer polls update:state while downloading.
 */

import { app, ipcMain, shell } from 'electron'
import { markQuitting } from './index'

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'up-to-date'; version: string }
  | { phase: 'available'; version: string; releaseUrl: string | null }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'downloaded'; version: string }
  | { phase: 'error'; message: string }

let lastState: UpdateState = { phase: 'idle' }
let wired = false

function setState(s: UpdateState): void {
  lastState = s
}

export function releaseUrlFor(version: string): string {
  return `https://github.com/loushurui93-art/cross-agent-sync/releases/tag/v${version}`
}

export function openReleasePage(version: string): void {
  void shell.openExternal(releaseUrlFor(version))
}

/** Numeric-triple comparison; a prerelease (with '-') ranks below a full release. */
function isNewer(latest: string, current: string): boolean {
  const pa = latest.split(/[-+]/)[0].split('.').map(Number)
  const pb = current.split(/[-+]/)[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return !latest.includes('-') && current.includes('-')
}

function ok<T>(data: T): { ok: true; data: T } {
  return { ok: true, data }
}

function err(e: unknown): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code: 'UPDATE_ERROR', message: String(e) } }
}

/** Minimal surface of electron-updater's autoUpdater we rely on. */
interface ElectronUpdaterLike {
  autoDownload: boolean
  checkForUpdates(): Promise<{ updateInfo?: { version?: string } } | null>
  downloadUpdate(): Promise<unknown>
  on(event: string, cb: (arg?: unknown) => void): unknown
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

/**
 * Resolve electron-updater's autoUpdater across CJS/ESM interop shapes
 * (v0.2.2/v0.2.3 lesson: under an ESM main bundle the named export can hide
 * behind `default`).
 */
async function loadAutoUpdater(): Promise<ElectronUpdaterLike> {
  const mod = (await import('electron-updater')) as unknown as {
    autoUpdater?: ElectronUpdaterLike
    default?: { autoUpdater?: ElectronUpdaterLike }
  }
  const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater
  if (!autoUpdater) throw new Error('electron-updater module did not expose autoUpdater')
  return autoUpdater
}

function wireEvents(autoUpdater: ElectronUpdaterLike): void {
  if (wired) return
  wired = true
  autoUpdater.on('download-progress', (arg) => {
    const p = arg as { percent?: number }
    const st = lastState
    if (st.phase === 'available' || st.phase === 'downloading') {
      setState({
        phase: 'downloading',
        version: st.version,
        percent: Math.round(p?.percent ?? 0)
      })
    }
  })
  autoUpdater.on('update-downloaded', (arg) => {
    const info = arg as { version?: string }
    setState({
      phase: 'downloaded',
      version: String(info?.version ?? (lastState as { version?: string }).version ?? '')
    })
  })
  autoUpdater.on('error', (err) => {
    setState({ phase: 'error', message: String(err) })
  })
}

export function registerUpdaterIpc(): void {
  ipcMain.on('app:version', (e) => {
    e.returnValue = app.getVersion()
  })

  ipcMain.handle('update:state', () => ok(lastState))

  ipcMain.handle('update:check', async () => {
    try {
      if (lastState.phase === 'downloading' || lastState.phase === 'downloaded') {
        return ok(lastState)
      }
      setState({ phase: 'checking' })
      const autoUpdater = await loadAutoUpdater()
      autoUpdater.autoDownload = false // ask user before downloading
      wireEvents(autoUpdater)
      const result = (await autoUpdater.checkForUpdates()) as {
        updateInfo?: { version?: string }
      } | null
      const latest = String(result?.updateInfo?.version ?? '')
      const current = app.getVersion()
      if (!latest || !isNewer(latest, current)) {
        const s: UpdateState = { phase: 'up-to-date', version: current }
        setState(s)
        return ok(s)
      }
      const s: UpdateState = {
        phase: 'available',
        version: latest,
        releaseUrl: releaseUrlFor(latest)
      }
      setState(s)
      return ok(s)
    } catch (e) {
      const s: UpdateState = { phase: 'error', message: String(e) }
      setState(s)
      return err(e)
    }
  })

  ipcMain.handle('update:download', async () => {
    try {
      if (lastState.phase === 'downloading' || lastState.phase === 'downloaded') {
        return ok(lastState)
      }
      const autoUpdater = await loadAutoUpdater()
      autoUpdater.autoDownload = false
      wireEvents(autoUpdater)

      let targetVersion = lastState.phase === 'available' ? lastState.version : ''
      if (!targetVersion) {
        const result = (await autoUpdater.checkForUpdates()) as {
          updateInfo?: { version?: string }
        } | null
        const latest = String(result?.updateInfo?.version ?? '')
        const current = app.getVersion()
        if (!latest || !isNewer(latest, current)) {
          const s: UpdateState = { phase: 'up-to-date', version: current }
          setState(s)
          return ok(s)
        }
        targetVersion = latest
      }

      const next: UpdateState = { phase: 'downloading', version: targetVersion, percent: 0 }
      setState(next)
      void autoUpdater.downloadUpdate().catch((e) => {
        setState({ phase: 'error', message: String(e) })
      })
      return ok(next)
    } catch (e) {
      const s: UpdateState = { phase: 'error', message: String(e) }
      setState(s)
      return err(e)
    }
  })

  ipcMain.handle('update:dismiss', () => {
    if (lastState.phase === 'available' || lastState.phase === 'error') {
      setState({ phase: 'idle' })
    }
    return ok(lastState)
  })

  ipcMain.handle('update:install', () => {
    try {
      const autoUpdaterPromise = loadAutoUpdater()
      void autoUpdaterPromise.then((autoUpdater) => {
        markQuitting()
        autoUpdater.quitAndInstall(false, true) // run installer after quit
      })
      return ok({ installing: true })
    } catch (e) {
      return err(e)
    }
  })

  ipcMain.handle('update:openRelease', (_e, raw: { version?: string }) => {
    openReleasePage(String(raw?.version ?? app.getVersion()))
    return ok(true)
  })
}
