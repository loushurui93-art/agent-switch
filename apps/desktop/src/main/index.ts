import {
  app,
  shell,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  nativeImage,
  screen
} from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { initServices, registerIpc, closeServices, db } from './services'
import { registerDataIpc } from './data'
import { restartMonitors, stopMonitors } from './files'
import { autoImportAll } from './conversations'
import { registerUpdaterIpc } from './updater'
import { loadPrefs, type AppPrefs } from './prefs'

let mainWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false

const singleInstanceOk = process.env.AGENT_SWITCH_E2E_DIR ? true : app.requestSingleInstanceLock()
if (!singleInstanceOk) {
  app.quit()
} else if (!process.env.AGENT_SWITCH_E2E_DIR) {
  app.on('second-instance', () => showMainWindow())
}

export function markQuitting(): void {
  isQuitting = true
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.destroy()
    quickWindow = null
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

export function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

export function hideQuickRelayWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.hide()
  }
}

function toggleQuickRelayWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) {
    quickWindow.hide()
    return
  }
  if (!quickWindow || quickWindow.isDestroyed()) {
    quickWindow = new BrowserWindow({
      width: 440,
      height: 450,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#FAF9F7',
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
      shell.openExternal(details.url)
      return { action: 'deny' }
    })
    loadRendererRoute(quickWindow, 'quick-relay')
  }
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const x = Math.round(display.workArea.x + (display.workArea.width - 440) / 2)
  const y = Math.round(display.workArea.y + Math.min(140, (display.workArea.height - 450) / 3))
  quickWindow.setPosition(x, y)
  quickWindow.show()
  quickWindow.focus()
}

export function applyRuntimePrefs(prefs: AppPrefs): void {
  if (process.env.AGENT_SWITCH_E2E_DIR) return
  globalShortcut.unregisterAll()
  const accel = prefs.quickRelayShortcut.trim()
  if (!accel) return
  try {
    const ok = globalShortcut.register(accel, () => toggleQuickRelayWindow())
    if (!ok) {
      console.warn(`[main] shortcut ${accel} could not be registered (possibly in use)`)
    }
  } catch (e) {
    console.warn(`[main] invalid shortcut ${accel}:`, e)
  }
}

function setupTray(): void {
  if (tray || process.env.AGENT_SWITCH_E2E_DIR) return
  try {
    const img = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    tray = new Tray(img)
    tray.setToolTip('Agent Switch · AI 接力助手')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开主窗口', click: () => showMainWindow() },
        { label: '快速交接浮窗', click: () => toggleQuickRelayWindow() },
        { type: 'separator' },
        {
          label: '退出软件',
          click: () => {
            isQuitting = true
            app.quit()
          }
        }
      ])
    )
    tray.on('click', () => showMainWindow())
  } catch (e) {
    console.warn('[main] tray setup failed:', e)
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1160,
    height: 780,
    minWidth: 880,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#FAF9F7',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('close', (e) => {
    if (!isQuitting && !process.env.AGENT_SWITCH_E2E_DIR && loadPrefs().minimizeToTray) {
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

  // surface renderer errors in the dev terminal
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
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  loadRendererRoute(mainWindow)
}

app.whenReady().then(() => {
  if (!singleInstanceOk) return
  electronApp.setAppUserModelId('com.agent-switch')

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
  if (!process.env.AGENT_SWITCH_E2E_DIR) setTimeout(() => autoImportAll(db), 2500)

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
  globalShortcut.unregisterAll()
  void stopMonitors()
  closeServices()
})
