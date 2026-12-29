/**
 * Lightweight user preferences stored in `<userData>/app-prefs.json`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

export interface AppPrefs {
  theme: 'light' | 'dark' | 'system'
  minimizeToTray: boolean
  quickRelayShortcut: string
}

export const DEFAULT_PREFS: AppPrefs = {
  theme: 'light',
  minimizeToTray: true,
  quickRelayShortcut: 'Alt+Shift+C'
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
          : DEFAULT_PREFS.quickRelayShortcut
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(patch: Partial<AppPrefs>): AppPrefs {
  const next: AppPrefs = { ...loadPrefs(), ...patch }
  const p = prefsPath()
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}
