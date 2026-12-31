/**
 * Lightweight user preferences stored in `<userData>/app-prefs.json`.
 * Uses atomic temp-file + rename-with-retry writes so crashes never corrupt
 * the preferences file on Windows.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { renameWithRetry } from '@agent-switch/adapter-common'

export interface AppPrefs {
  theme: 'light' | 'dark' | 'system'
  minimizeToTray: boolean
  quickRelayShortcut: string
  launchAtLogin: boolean
}

export const DEFAULT_PREFS: AppPrefs = {
  theme: 'light',
  minimizeToTray: true,
  quickRelayShortcut: 'Alt+Shift+C',
  launchAtLogin: false
}

function prefsPath(): string {
  return join(app.getPath('userData'), 'app-prefs.json')
}

export function loadPrefs(): AppPrefs {
  const p = prefsPath()
  if (!existsSync(p)) return { ...DEFAULT_PREFS }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<AppPrefs>
    const theme =
      raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
        ? raw.theme
        : DEFAULT_PREFS.theme
    return {
      theme,
      minimizeToTray:
        typeof raw.minimizeToTray === 'boolean' ? raw.minimizeToTray : DEFAULT_PREFS.minimizeToTray,
      quickRelayShortcut:
        typeof raw.quickRelayShortcut === 'string'
          ? raw.quickRelayShortcut
          : DEFAULT_PREFS.quickRelayShortcut,
      launchAtLogin:
        typeof raw.launchAtLogin === 'boolean' ? raw.launchAtLogin : DEFAULT_PREFS.launchAtLogin
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(patch: Partial<AppPrefs>): AppPrefs {
  const next: AppPrefs = { ...loadPrefs(), ...patch }
  const p = prefsPath()
  mkdirSync(dirname(p), { recursive: true })
  const nonce = Math.random().toString(36).slice(2, 8)
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}-${nonce}`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  try {
    renameWithRetry(tmp, p)
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* best-effort cleanup */
    }
    throw err
  }
  return next
}
