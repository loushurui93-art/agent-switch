export type ThemeMode = 'light' | 'dark' | 'system'

const THEME_KEY = 'as.theme'
const LEGACY_THEME_KEY = 'cas.theme'

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return mode
}

export function applyTheme(mode: ThemeMode): 'light' | 'dark' {
  const resolved = resolveTheme(mode)
  document.documentElement.setAttribute('data-theme', resolved)
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* ignore */
  }
  return resolved
}

export function getStoredTheme(): ThemeMode {
  try {
    let v = localStorage.getItem(THEME_KEY)
    if (!v) {
      v = localStorage.getItem(LEGACY_THEME_KEY)
      if (v) localStorage.setItem(THEME_KEY, v)
    }
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* ignore */
  }
  return 'light'
}
