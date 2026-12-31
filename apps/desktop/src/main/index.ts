import {
  app,
  shell,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  globalShortcut,
  nativeImage,
  nativeTheme,
  screen
} from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { initServices, registerIpc, closeServices, db } from './services'
import { registerDataIpc } from './data'
import { restartMonitors, stopMonitors } from './files'
import { autoImportAll, buildQuickRelay, isImportRunning, syncAllGlobal } from './conversations'
import { countConnectedAgents } from './agents'
import { registerUpdaterIpc } from './updater'
import { loadPrefs, type AppPrefs } from './prefs'

const AUTO_SYNC_INTERVAL_MS = 75_000
const FOCUS_SYNC_COOLDOWN_MS = 30_000

let mainWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let syncTimer: NodeJS.Timeout | null = null
let lastFocusSyncAt = 0

let shortcutRegistered = false
let shortcutConflict: string | null = null

export interface ShortcutStatus {
  shortcutRegistered: boolean
  shortcutConflict: string | null
}

export function getShortcutStatus(): ShortcutStatus {
  return { shortcutRegistered, shortcutConflict }
}

const isE2E = Boolean(process.env.AGENT_SWITCH_E2E_DIR)
const startHidden = process.argv.includes('--hidden') && !isE2E

const singleInstanceOk = isE2E ? true : app.requestSingleInstanceLock()
if (!singleInstanceOk) {
  app.quit()
} else if (!isE2E) {
  app.on('second-instance', () => showMainWindow())
}

export function markQuitting(): void {
  isQuitting = true
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.destroy()
    quickWindow = null
  }
}

function resolveBackgroundColor(): string {
  const pref = loadPrefs().theme
  const useDark = pref === 'dark' || (pref === 'system' && nativeTheme.shouldUseDarkColors)
  return useDark ? '#131416' : '#FAF9F7'
}

function showDesktopToast(title: string, body: string): void {
  if (isE2E) return
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show()
    }
  } catch {
    /* ignore toast errors */
  }
}

function loadRendererRoute(win: BrowserWindow, hash = ''): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL'].replace(/#.*$/, '')
    void win.loadURL(hash ? `${base}#${hash}` : base)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined)
  }
}

function triggerFocusSync(): void {
  if (isE2E || isImportRunning()) return
  const now = Date.now()
  if (now - lastFocusSyncAt < FOCUS_SYNC_COOLDOWN_MS) return
  lastFocusSyncAt = now
  void autoImportAll(db)
}

export function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  triggerFocusSync()
}

export function hideQuickRelayWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.hide()
  }
}

function ensureQuickRelayWindow(): BrowserWindow {
  if (!quickWindow || quickWindow.isDestroyed()) {
    quickWindow = new BrowserWindow({
      width: 440,
      height: 450,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: resolveBackgroundColor(),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true
      }
    })
    quickWindow.on('blur', () => {
      quickWindow?.hide()
    })
    quickWindow.on('closed', () => {
      quickWindow = null
    })
    quickWindow.webContents.setWindowOpenHandler((details) => {
      void shell.openExternal(details.url)
      return { action: 'deny' }
    })
    loadRendererRoute(quickWindow, 'quick-relay')
  }
  return quickWindow
}

export function openQuickRelayWindow(): void {
  const win = ensureQuickRelayWindow()
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const x = Math.round(display.workArea.x + (display.workArea.width - 440) / 2)
  const y = Math.round(display.workArea.y + Math.min(140, (display.workArea.height - 450) / 3))
  win.setPosition(x, y)
  win.show()
  win.focus()
}

function toggleQuickRelayWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) {
    quickWindow.hide()
    return
  }
  openQuickRelayWindow()
}

function applyLoginItemSettings(launchAtLogin: boolean): void {
  if (isE2E || !app.isPackaged) return
  try {
    app.setLoginItemSettings({
      openAtLogin: launchAtLogin,
      args: launchAtLogin ? ['--hidden'] : []
    })
  } catch (e) {
    console.warn('[main] setLoginItemSettings failed:', e)
  }
}

export function applyRuntimePrefs(prefs: AppPrefs): void {
  if (isE2E) {
    shortcutRegistered = false
    shortcutConflict = null
    return
  }

  applyLoginItemSettings(prefs.launchAtLogin)

  globalShortcut.unregisterAll()
  shortcutRegistered = false
  shortcutConflict = null

  const accel = prefs.quickRelayShortcut.trim()
  if (!accel) return
  try {
    const ok = globalShortcut.register(accel, () => toggleQuickRelayWindow())
    if (ok) {
      shortcutRegistered = true
    } else {
      shortcutConflict = `快捷键 ${accel} 已被其他程序占用，请更换组合`
      console.warn(`[main] shortcut ${accel} could not be registered (possibly in use)`)
    }
  } catch (e) {
    shortcutConflict = `快捷键 ${accel} 格式无效，请重新设置`
    console.warn(`[main] invalid shortcut ${accel}:`, e)
  }
}

function buildTrayMenu(): Menu {
  const connected = countConnectedAgents()
  return Menu.buildFromTemplate([
    { label: '打开 Agent Switch', click: () => showMainWindow() },
    {
      label: '⚡ 复制最近进度',
      click: () => {
        void (async () => {
          try {
            const res = await buildQuickRelay(db(), { copyToClipboard: true })
            showDesktopToast('已复制最近进度', `${res.title}（${res.charCount} 字）`)
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            showDesktopToast('复制最近进度失败', msg)
          }
        })()
      }
    },
    {
      label: '立即同步聊天记录',
      click: () => {
        void (async () => {
          try {
            await syncAllGlobal(db(), { force: false })
            showDesktopToast('同步完成', '已刷新所有本地 AI 聊天记录')
            refreshTrayMenu()
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            showDesktopToast('同步失败', msg)
          }
        })()
      }
    },
    { label: `已连接 ${connected} 个工具`, enabled: false },
    { label: '打开快捷浮窗', click: () => openQuickRelayWindow() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
}

export function refreshTrayMenu(): void {
  if (!tray) return
  try {
    tray.setContextMenu(buildTrayMenu())
  } catch {
    /* ignore tray update errors */
  }
}

function setupTray(): void {
  if (tray || isE2E) return
  try {
    const img = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    tray = new Tray(img)
    tray.setToolTip('Agent Switch · AI 接力助手')
    refreshTrayMenu()
    tray.on('click', () => showMainWindow())
    tray.on('right-click', () => {
      refreshTrayMenu()
      tray?.popUpContextMenu(buildTrayMenu())
    })
  } catch (e) {
    console.warn('[main] tray setup failed:', e)
  }
}

function startBackgroundSync(): void {
  if (isE2E) return
  setTimeout(() => void autoImportAll(db), 2500)
  if (syncTimer) clearInterval(syncTimer)
  syncTimer = setInterval(() => {
    if (!isImportRunning()) {
      void autoImportAll(db)
    }
  }, AUTO_SYNC_INTERVAL_MS)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1160,
    height: 780,
    minWidth: 880,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: resolveBackgroundColor(),
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (!startHidden) {
      mainWindow?.show()
    }
  })

  mainWindow.on('focus', () => {
    triggerFocusSync()
  })

  mainWindow.on('show', () => {
    triggerFocusSync()
  })

  mainWindow.on('close', (e) => {
    if (!isQuitting && !isE2E && loadPrefs().minimizeToTray) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    if (quickWindow && !quickWindow.isDestroyed()) {
      quickWindow.destroy()
      quickWindow = null
    }
  })

  // Surface renderer errors in the dev terminal
  mainWindow.webContents.on('console-message', (_e, _level, message) => {
    if (!message.includes('Electron Security Warning')) console.log('[renderer]', message)
  })
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) =>
    console.error('[renderer] failed to load', code, desc, url)
  )
  mainWindow.webContents.on('render-process-gone', (_e, details) =>
    console.error('[renderer] process gone', details.reason)
  )

  mainWindow.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  loadRendererRoute(mainWindow)
}

app.whenReady().then(() => {
  if (!singleInstanceOk) return
  electronApp.setAppUserModelId('org.agentswitch.desktop')

  // E2E isolation: tests set AGENT_SWITCH_E2E_DIR so they never touch real data
  if (process.env.AGENT_SWITCH_E2E_DIR) {
    app.setPath('userData', process.env.AGENT_SWITCH_E2E_DIR)
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initServices()
  registerIpc()
  registerDataIpc()
  registerUpdaterIpc()
  console.log('[main] services ready')
  createWindow()
  setupTray()
  applyRuntimePrefs(loadPrefs())
  void restartMonitors(db)
  startBackgroundSync()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showMainWindow()
  })
})

app.on('before-quit', () => {
  isQuitting = true
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  if (syncTimer) {
    clearInterval(syncTimer)
    syncTimer = null
  }
  globalShortcut.unregisterAll()
  if (tray) {
    tray.destroy()
    tray = null
  }
  void stopMonitors()
  closeServices()
})
