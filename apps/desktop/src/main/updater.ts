/**
 * In-app updates via electron-updater against GitHub Releases. Packaged
 * builds only — `pnpm dev` / unpackaged runs return a friendly message without
 * crashing. electron-builder emits `latest.yml` + blockmap alongside the
 * installer on tagged CI builds.
 *
 * State changes are pushed live to renderer windows via `update:stateChanged`.
 */

import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { markQuitting } from './index'
import { stopMonitors } from './files'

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

function broadcastState(s: UpdateState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('update:stateChanged', s)
    }
  }
}

function setState(s: UpdateState): void {
  lastState = s
  broadcastState(s)
}

export function releaseUrlFor(version: string): string {
  return `https://github.com/loushurui93-art/agent-switch/releases/tag/v${version}`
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
  const msg = e instanceof Error ? e.message : String(e)
  return { ok: false, error: { code: 'UPDATE_ERROR', message: msg } }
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
 * (under an ESM main bundle the named export can hide behind `default`).
 */
async function loadAutoUpdater(): Promise<ElectronUpdaterLike> {
  const mod = (await import('electron-updater')) as unknown as {
    autoUpdater?: ElectronUpdaterLike
    default?: { autoUpdater?: ElectronUpdaterLike }
  }
  const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater
  if (!autoUpdater) throw new Error('更新组件加载失败，请稍后重试或前往发布页手动下载')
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
  autoUpdater.on('error', (e) => {
    const msg = e instanceof Error ? e.message : String(e)
    setState({ phase: 'error', message: `检查或下载更新失败：${msg}` })
  })
}

export function registerUpdaterIpc(): void {
  ipcMain.on('app:version', (e) => {
    e.returnValue = app.getVersion()
  })

  ipcMain.handle('update:state', () => ok(lastState))

  ipcMain.handle('update:check', async () => {
    if (!app.isPackaged) {
      const s: UpdateState = { phase: 'up-to-date', version: app.getVersion() }
      setState(s)
      return ok(s)
    }
    if (
      lastState.phase === 'checking' ||
      lastState.phase === 'downloading' ||
      lastState.phase === 'downloaded'
    ) {
      return ok(lastState)
    }
    try {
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
      const msg = e instanceof Error ? e.message : String(e)
      const s: UpdateState = { phase: 'error', message: `检查更新失败：${msg}` }
      setState(s)
      return err(msg)
    }
  })

  ipcMain.handle('update:download', async () => {
    if (!app.isPackaged) {
      const s: UpdateState = {
        phase: 'error',
        message: '当前为开发模式，不支持自动下载更新，请前往发布页下载安装包'
      }
      setState(s)
      return ok(s)
    }
    if (lastState.phase === 'downloading' || lastState.phase === 'downloaded') {
      return ok(lastState)
    }
    try {
      const autoUpdater = await loadAutoUpdater()
      autoUpdater.autoDownload = false
      wireEvents(autoUpdater)

      let targetVersion = lastState.phase === 'available' ? lastState.version : ''
      if (!targetVersion) {
        setState({ phase: 'checking' })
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
        const msg = e instanceof Error ? e.message : String(e)
        setState({ phase: 'error', message: `下载更新失败：${msg}` })
      })
      return ok(next)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const s: UpdateState = { phase: 'error', message: `下载更新失败：${msg}` }
      setState(s)
      return err(msg)
    }
  })

  ipcMain.handle('update:dismiss', () => {
    if (lastState.phase === 'available' || lastState.phase === 'error') {
      setState({ phase: 'idle' })
    }
    return ok(lastState)
  })

  ipcMain.handle('update:install', () => {
    if (!app.isPackaged) {
      return ok({ installing: false, message: '当前为开发模式，不支持自动安装更新' })
    }
    try {
      void (async () => {
        try {
          const autoUpdater = await loadAutoUpdater()
          markQuitting()
          await stopMonitors()
          autoUpdater.quitAndInstall(false, true)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          setState({ phase: 'error', message: `启动安装失败：${msg}` })
        }
      })()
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
