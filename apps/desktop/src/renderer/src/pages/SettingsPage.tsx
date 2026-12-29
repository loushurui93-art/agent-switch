import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  CheckCircle2,
  CircleAlert,
  Download,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun
} from 'lucide-react'
import {
  api,
  type AppPrefs,
  type DoctorFinding,
  type UpdateState as ClientUpdateState
} from '../lib/api'
import { friendlyError } from '../lib/labels'
import { applyTheme, getStoredTheme, type ThemeMode } from '../lib/theme'

const APP_VERSION: string = (window as unknown as { api: { appInfo: { version: string } } }).api
  .appInfo.version

interface BackupRow {
  name: string
  file: string
}

export default function SettingsPage({
  onThemeChange,
  onToast
}: {
  onThemeChange: (mode: ThemeMode) => void
  onToast: (msg: string) => void
}): React.ReactElement {
  const [prefs, setPrefs] = useState<AppPrefs>({
    theme: getStoredTheme(),
    minimizeToTray: true,
    quickRelayShortcut: 'Alt+Shift+C'
  })
  const [backups, setBackups] = useState<BackupRow[]>([])
  const [doctor, setDoctor] = useState<DoctorFinding[] | null>(null)
  const [doctorBusy, setDoctorBusy] = useState(false)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateState, setUpdateState] = useState<ClientUpdateState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)

  const stopPolling = (): void => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current)
      pollTimer.current = null
    }
  }

  const startPolling = (): void => {
    stopPolling()
    pollTimer.current = setInterval(async () => {
      try {
        const st = await api.update.state()
        setUpdateState(st)
        if (
          st.phase === 'up-to-date' ||
          st.phase === 'downloaded' ||
          st.phase === 'error' ||
          st.phase === 'idle'
        ) {
          stopPolling()
          setUpdateBusy(false)
        }
      } catch {
        /* transient */
      }
    }, 800)
  }

  useEffect(() => {
    void (async () => {
      try {
        const [p, list, up] = await Promise.all([
          api.prefs.get(),
          api.data.listBackups(),
          api.update.state().catch(() => null)
        ])
        setPrefs(p)
        setBackups(list)
        if (up && up.phase !== 'idle') {
          setUpdateState(up)
          if (up.phase === 'downloading') {
            setUpdateBusy(true)
            startPolling()
          }
        }
      } catch {
        /* ignore */
      }
    })()
    return stopPolling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const updatePref = async (patch: Partial<AppPrefs>): Promise<void> => {
    try {
      const next = await api.prefs.save(patch)
      setPrefs(next)
      if (patch.theme) {
        applyTheme(patch.theme)
        onThemeChange(patch.theme)
      }
      onToast('设置已保存。')
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  const checkUpdate = async (): Promise<void> => {
    setUpdateBusy(true)
    setError(null)
    stopPolling()
    try {
      const s = await api.update.check()
      setUpdateState(s)
      if (s.phase === 'downloading') {
        startPolling()
      } else {
        setUpdateBusy(false)
      }
    } catch (e) {
      setError(friendlyError(e))
      setUpdateBusy(false)
    }
  }

  const startDownload = async (): Promise<void> => {
    setUpdateBusy(true)
    setError(null)
    try {
      const s = await api.update.download()
      setUpdateState(s)
      if (s.phase === 'downloading') {
        startPolling()
      } else {
        setUpdateBusy(false)
      }
    } catch (e) {
      setError(friendlyError(e))
      setUpdateBusy(false)
    }
  }

  const dismissUpdate = async (): Promise<void> => {
    stopPolling()
    setUpdateBusy(false)
    try {
      await api.update.dismiss()
    } catch {
      /* ignore */
    }
    setUpdateState(null)
  }

  const runHealthCheck = async (): Promise<void> => {
    setDoctorBusy(true)
    setDoctor(null)
    try {
      setDoctor(await api.doctor.run())
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setDoctorBusy(false)
    }
  }

  const createBackup = async (): Promise<void> => {
    try {
      await api.data.backup()
      setBackups(await api.data.listBackups())
      onToast('已创建一份数据备份。')
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  const restoreBackup = async (name: string): Promise<void> => {
    if (!window.confirm(`确认恢复到备份「${name}」？（恢复前会自动先存一份现在的快照）`)) return
    try {
      await api.data.restore(name)
      onToast('已恢复数据，重启软件后全部生效。')
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-8 py-7">
      <div>
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">设置</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">外观、后台常驻、更新与备份。</p>
      </div>

      {error && (
        <div className="rounded-xl bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      {/* Appearance & behavior */}
      <section
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">外观与使用习惯</h2>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <div className="text-sm text-[var(--text-primary)]">界面配色</div>
            <div className="text-xs text-[var(--text-muted)]">温润浅色适合白天，深色适合夜间。</div>
          </div>
          <div className="flex rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs">
            {(
              [
                { id: 'light', label: '浅色', Icon: Sun },
                { id: 'dark', label: '深色', Icon: Moon },
                { id: 'system', label: '跟随系统', Icon: Monitor }
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => void updatePref({ theme: id })}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors ${
                  prefs.theme === id
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <div className="text-sm text-[var(--text-primary)]">关闭窗口时留在右下角托盘</div>
            <div className="text-xs text-[var(--text-muted)]">
              平时默默在后台待命，点托盘图标就能随时叫出来。
            </div>
          </div>
          <Toggle
            checked={prefs.minimizeToTray}
            onChange={(v) => void updatePref({ minimizeToTray: v })}
          />
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-sm text-[var(--text-primary)]">全局快速交接快捷键</div>
            <div className="text-xs text-[var(--text-muted)]">
              随时按下{' '}
              <kbd className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]">
                Alt+Shift+C
              </kbd>{' '}
              弹出迷你浮窗，一键把进度带给别的 AI。
            </div>
          </div>
          <Toggle
            checked={Boolean(prefs.quickRelayShortcut)}
            onChange={(v) => void updatePref({ quickRelayShortcut: v ? 'Alt+Shift+C' : '' })}
          />
        </div>
      </section>

      {/* Updates */}
      <section
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">软件更新</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">当前版本 v{APP_VERSION}</p>
          </div>
          <div className="flex items-center gap-2">
            {updateState?.phase === 'downloaded' && (
              <button
                onClick={() => void api.update.install()}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                重启并安装 v{updateState.version}
              </button>
            )}
            <button
              onClick={() => void checkUpdate()}
              disabled={updateBusy || updateState?.phase === 'downloading'}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${updateBusy && updateState?.phase !== 'downloading' ? 'animate-spin' : ''}`}
              />
              {updateState?.phase === 'downloading'
                ? '下载中…'
                : updateBusy
                  ? '检查中…'
                  : '检查更新'}
            </button>
          </div>
        </div>
        {updateState?.phase === 'available' && (
          <div className="mt-4 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/45 p-4">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              发现新版本 v{updateState.version}，是否下载此次更新？
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                onClick={() => void startDownload()}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                立即下载 v{updateState.version}
              </button>
              <button
                onClick={() => void dismissUpdate()}
                className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                暂不下载
              </button>
              <button
                onClick={() => void api.update.openRelease(updateState.version)}
                className="ml-auto cursor-pointer text-xs font-medium text-[var(--accent)] hover:underline"
              >
                查看更新内容
              </button>
            </div>
          </div>
        )}
        {updateState?.phase === 'downloading' && (
          <div className="mt-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>正在下载新版本 v{updateState.version}…</span>
              <span className="tabular-nums text-[var(--text-muted)]">{updateState.percent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                style={{ width: `${Math.min(100, Math.max(0, updateState.percent))}%` }}
              />
            </div>
          </div>
        )}
        {updateState &&
          updateState.phase !== 'available' &&
          updateState.phase !== 'downloading' && (
            <div className="mt-3 text-xs text-[var(--text-secondary)]">
              {updateState.phase === 'up-to-date' && `已经是最新版本（v${updateState.version}）。`}
              {updateState.phase === 'downloaded' &&
                `新版本 v${updateState.version} 已准备好，点上方按钮重启即可完成升级。`}
              {updateState.phase === 'error' && `检查更新失败：${updateState.message}`}
            </div>
          )}
      </section>

      {/* Health Check */}
      <section
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">一键体检</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              快速检查本机数据、工具连接是否一切正常。
            </p>
          </div>
          <button
            onClick={() => void runHealthCheck()}
            disabled={doctorBusy}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {doctorBusy ? '体检中…' : '开始体检'}
          </button>
        </div>

        {doctor && (
          <div className="mt-4 space-y-1.5">
            {doctor.map((f, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2 text-xs"
              >
                <div className="flex items-center gap-2 text-[var(--text-primary)]">
                  {f.status === 'ok' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                  ) : (
                    <CircleAlert
                      className="h-3.5 w-3.5 shrink-0"
                      style={{
                        color: f.status === 'fail' ? 'var(--danger)' : 'var(--warning)'
                      }}
                    />
                  )}
                  <span className="font-medium">{f.name.replace(/MCP/g, '连接')}</span>
                </div>
                <span className="truncate text-[var(--text-muted)]">{f.detail ?? ''}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Backups */}
      <section
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">数据备份与恢复</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              所有记录都在你自己的电脑里，随时可以一键备份。
            </p>
          </div>
          <button
            onClick={() => void createBackup()}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Archive className="h-3.5 w-3.5" />
            立即备份
          </button>
        </div>
        {backups.length > 0 && (
          <div className="mt-4 space-y-1.5">
            {backups.map((b) => (
              <div
                key={b.name}
                className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2 text-xs"
              >
                <span className="truncate text-[var(--text-secondary)]">{b.name}</span>
                <button
                  onClick={() => void restoreBackup(b.name)}
                  className="shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  恢复
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function Toggle({
  checked,
  onChange
}: {
  checked: boolean
  onChange: (next: boolean) => void
}): React.ReactElement {
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors ${
        checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'left-[22px]' : 'left-0.5'
        }`}
      />
    </button>
  )
}
