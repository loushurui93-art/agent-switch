import { useEffect, useState } from 'react'
import {
  Archive,
  CheckCircle2,
  CircleAlert,
  Download,
  ExternalLink,
  FolderOpen,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
  Wrench
} from 'lucide-react'
import {
  api,
  type AppPrefs,
  type BackupItem,
  type DoctorFinding,
  type UpdateState as ClientUpdateState
} from '../lib/api'
import { formatBackupDate, formatFileSize, friendlyError, sanitizePlainText } from '../lib/labels'
import { applyTheme, getStoredTheme, type ThemeMode } from '../lib/theme'
import type { ToastTone } from '../App'

const SHORTCUT_PRESETS = ['Alt+Shift+C', 'Ctrl+Shift+C', 'Alt+Shift+Q']

export default function SettingsPage({
  onThemeChange,
  onToast
}: {
  onThemeChange: (mode: ThemeMode) => void
  onToast: (msg: string, tone?: ToastTone) => void
}): React.ReactElement {
  const appVersion = api.appInfo.version ?? 'dev'
  const [prefs, setPrefs] = useState<AppPrefs>({
    theme: getStoredTheme(),
    minimizeToTray: true,
    launchAtLogin: false,
    quickRelayShortcut: 'Alt+Shift+C'
  })
  const [shortcutDraft, setShortcutDraft] = useState('Alt+Shift+C')
  const [shortcutConflict, setShortcutConflict] = useState<string | null>(null)
  const [backups, setBackups] = useState<BackupItem[]>([])
  const [confirmRestoreName, setConfirmRestoreName] = useState<string | null>(null)
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null)
  const [doctor, setDoctor] = useState<DoctorFinding[] | null>(null)
  const [doctorBusy, setDoctorBusy] = useState(false)
  const [fixingKey, setFixingKey] = useState<string | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateState, setUpdateState] = useState<ClientUpdateState | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const [p, list, up] = await Promise.all([
          api.prefs.get(),
          api.data.listBackups(),
          api.update.state().catch(() => null)
        ])
        setPrefs(p)
        setShortcutDraft(p.quickRelayShortcut)
        setShortcutConflict(p.shortcutConflict ?? null)
        setBackups(list)
        if (up && up.phase !== 'idle') {
          setUpdateState(up)
          if (up.phase === 'downloading' || up.phase === 'checking') {
            setUpdateBusy(true)
          }
        }
      } catch {
        /* ignore */
      }
    })()

    const unsubscribe = api.update.onStateChanged((st) => {
      setUpdateState(st)
      if (st.phase === 'checking' || st.phase === 'downloading') {
        setUpdateBusy(true)
      } else {
        setUpdateBusy(false)
      }
    })
    return unsubscribe
  }, [])

  const updatePref = async (patch: Partial<AppPrefs>, msg = '设置已保存。'): Promise<void> => {
    try {
      const next = await api.prefs.save(patch)
      setPrefs(next)
      if (patch.quickRelayShortcut !== undefined) {
        setShortcutDraft(next.quickRelayShortcut)
      }
      setShortcutConflict(next.shortcutConflict ?? null)
      if (patch.theme) {
        applyTheme(patch.theme)
        onThemeChange(patch.theme)
      }
      onToast(msg)
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  const applyShortcut = async (combo: string): Promise<void> => {
    const trimmed = combo.trim()
    await updatePref(
      { quickRelayShortcut: trimmed },
      trimmed ? `快速交接快捷键已改为 ${trimmed}。` : '已关闭全局快捷键。'
    )
  }

  const openQuickRelayTest = async (): Promise<void> => {
    try {
      await api.window.openQuickRelay()
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const checkUpdate = async (): Promise<void> => {
    setUpdateBusy(true)
    setError(null)
    try {
      const s = await api.update.check()
      setUpdateState(s)
      if (s.phase !== 'downloading' && s.phase !== 'checking') {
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
      if (s.phase !== 'downloading') {
        setUpdateBusy(false)
      }
    } catch (e) {
      setError(friendlyError(e))
      setUpdateBusy(false)
    }
  }

  const dismissUpdate = async (): Promise<void> => {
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
    setError(null)
    try {
      setDoctor(await api.doctor.run())
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setDoctorBusy(false)
    }
  }

  const fixFinding = async (f: DoctorFinding, idx: number): Promise<void> => {
    const key = f.id ?? String(idx)
    setFixingKey(key)
    setError(null)
    try {
      const res = await api.doctor.fix({ checkId: f.id, agentId: f.agentId })
      setDoctor(res.findings)
      onToast(
        sanitizePlainText(res.message || (res.fixed ? '已自动修复。' : '暂未完成修复。')),
        res.fixed ? 'success' : 'error'
      )
    } catch (e) {
      onToast(friendlyError(e), 'error')
    } finally {
      setFixingKey(null)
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

  const openBackupFolder = async (): Promise<void> => {
    try {
      await api.data.openBackupDir()
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const restoreBackup = async (name: string): Promise<void> => {
    try {
      await api.data.restore(name)
      setConfirmRestoreName(null)
      setBackups(await api.data.listBackups())
      onToast('已恢复数据（恢复前已自动存好当前快照），重启软件后全部生效。')
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  const deleteBackup = async (name: string): Promise<void> => {
    try {
      await api.data.deleteBackup(name)
      setConfirmDeleteName(null)
      setBackups(await api.data.listBackups())
      onToast('已删除这份备份。')
    } catch (e) {
      onToast(friendlyError(e), 'error')
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-8 py-7">
      <div>
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">设置</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          外观、快捷键、体检、更新与备份。
        </p>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]">
          <CircleAlert className="h-4 w-4 shrink-0" />
          <span>{error}</span>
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
            <div className="text-sm text-[var(--text-primary)]">开机自动启动</div>
            <div className="text-xs text-[var(--text-muted)]">
              打开电脑后默默准备好，随时按下快捷键就能把进度带给别的 AI。
            </div>
          </div>
          <Toggle
            checked={Boolean(prefs.launchAtLogin)}
            onChange={(v) => void updatePref({ launchAtLogin: v })}
          />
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

        {/* Shortcut section with presets, custom input, conflict banner, and test button */}
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm text-[var(--text-primary)]">全局快速交接快捷键</div>
              <div className="text-xs text-[var(--text-muted)]">
                随时按下快捷键弹出迷你浮窗，一键把进度带给别的 AI。
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void openQuickRelayTest()}
                className="flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="h-3 w-3" />
                试一下浮窗
              </button>
              <Toggle
                checked={Boolean(prefs.quickRelayShortcut)}
                onChange={(v) => void applyShortcut(v ? shortcutDraft || 'Alt+Shift+C' : '')}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SHORTCUT_PRESETS.map((combo) => {
              const active = prefs.quickRelayShortcut === combo
              return (
                <button
                  key={combo}
                  onClick={() => void applyShortcut(combo)}
                  className={`cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {combo}
                </button>
              )
            })}
            <div className="ml-auto flex items-center gap-1.5">
              <input
                value={shortcutDraft}
                onChange={(e) => setShortcutDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void applyShortcut(shortcutDraft)
                }}
                placeholder="例如 Alt+Shift+R"
                aria-label="自定义快捷键"
                className="w-36 rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
              />
              <button
                onClick={() => void applyShortcut(shortcutDraft)}
                className="cursor-pointer rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                应用
              </button>
            </div>
          </div>

          {shortcutConflict && (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3.5 py-2 text-xs text-[var(--warning)]">
              <CircleAlert className="h-3.5 w-3.5 shrink-0" />
              <span>{sanitizePlainText(shortcutConflict)}</span>
            </div>
          )}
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
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">当前版本 v{appVersion}</p>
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
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
              <span>
                {updateState.phase === 'up-to-date' &&
                  `已经是最新版本（v${updateState.version}）。`}
                {updateState.phase === 'downloaded' &&
                  `新版本 v${updateState.version} 已准备好，点上方按钮重启即可完成升级。`}
                {updateState.phase === 'error' &&
                  `更新没有成功：${friendlyError(updateState.message)}`}
              </span>
              {updateState.phase === 'error' && (
                <button
                  onClick={() => void api.update.openRelease('latest')}
                  className="flex cursor-pointer items-center gap-1 font-medium text-[var(--accent)] hover:underline"
                >
                  去下载页手动下载
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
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
            {doctor.map((f, i) => {
              const key = f.id ?? String(i)
              const fixing = fixingKey === key
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2 text-[var(--text-primary)]">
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
                    <div className="min-w-0">
                      <div className="font-medium">{sanitizePlainText(f.name)}</div>
                      {f.detail && (
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {sanitizePlainText(f.detail)}
                        </div>
                      )}
                    </div>
                  </div>
                  {f.fixable && f.status !== 'ok' && (
                    <button
                      disabled={fixing}
                      onClick={() => void fixFinding(f, i)}
                      className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                    >
                      {fixing ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wrench className="h-3 w-3" />
                      )}
                      {f.fixLabel ? sanitizePlainText(f.fixLabel) : '一键修复'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Backups */}
      <section
        className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5"
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">数据备份与恢复</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              所有记录都在你自己的电脑里，随时可以一键备份。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void openBackupFolder()}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              打开文件夹
            </button>
            <button
              onClick={() => void createBackup()}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Archive className="h-3.5 w-3.5" />
              立即备份
            </button>
          </div>
        </div>
        {backups.length > 0 ? (
          <div className="mt-4 space-y-1.5">
            {backups.map((b) => {
              const restoring = confirmRestoreName === b.name
              const deleting = confirmDeleteName === b.name
              const dateLabel = formatBackupDate(b.mtimeMs)
              const sizeLabel = formatFileSize(b.sizeBytes)
              return (
                <div
                  key={b.name}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text-primary)]">{b.name}</div>
                    {(dateLabel || sizeLabel) && (
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] tabular-nums text-[var(--text-muted)]">
                        {dateLabel && <span>{dateLabel}</span>}
                        {dateLabel && sizeLabel && <span>·</span>}
                        {sizeLabel && <span>{sizeLabel}</span>}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {restoring ? (
                      <>
                        <button
                          onClick={() => void restoreBackup(b.name)}
                          className="cursor-pointer rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-ink)]"
                        >
                          确认恢复
                        </button>
                        <button
                          onClick={() => setConfirmRestoreName(null)}
                          className="cursor-pointer rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                      </>
                    ) : deleting ? (
                      <>
                        <button
                          onClick={() => void deleteBackup(b.name)}
                          className="cursor-pointer rounded-lg bg-[var(--danger)] px-2.5 py-1 text-[11px] font-medium text-white"
                        >
                          确认删除
                        </button>
                        <button
                          onClick={() => setConfirmDeleteName(null)}
                          className="cursor-pointer rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => {
                            setConfirmDeleteName(null)
                            setConfirmRestoreName(b.name)
                          }}
                          className="cursor-pointer rounded-lg px-2.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                        >
                          恢复
                        </button>
                        <button
                          onClick={() => {
                            setConfirmRestoreName(null)
                            setConfirmDeleteName(b.name)
                          }}
                          aria-label="删除备份"
                          className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-dashed border-[var(--border)] py-4 text-center text-xs text-[var(--text-muted)]">
            还没有备份记录，点右上角「立即备份」就能存一份。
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
