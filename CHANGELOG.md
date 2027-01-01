# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.2.0] - 2027-01-01

### Added
- **First-Class Kimi Code Support (`kimi-code`)**:
  - Added `@agent-switch/adapter-kimi-code` with installation detection for both `$KIMI_CODE_HOME` / `~/.kimi-code` and legacy `$KIMI_SHARE_DIR` / `~/.kimi`, BOM/0-byte-safe `<home>/mcp.json` configuration, fenced `AGENTS.md` rule merging (preserving original backups), project-level `.kimi-code/mcp.json` / `.kimi/mcp.json` shadowing checks, stale-config repair hints, and safe disconnect.
  - Added read-only conversation sync for both Kimi Code v2 (`state.json` + `agents/main/wire.jsonl` + `projects.json` + `session_index.jsonl`, filtering `injection`/`skill_activation`/`task` prompts and `think` blocks, deduplicating repeated `message.id`, condensing attachments/images, ignoring subagents) and legacy Python `kimi-cli` (`kimi.json` + `context.jsonl`).
  - Integrated Kimi Code workspace name discovery (`projects.json`), live MCP sync (`AGENT_SWITCH_KIMI_CODE_HOME` / `KIMI_CODE_HOME`), desktop UI badge (`Ki`, light & dark themes), filters, and Quick Relay popup (`1`–`6`, resized to `495px`).
  - Updated `README.md`, `README.zh-CN.md`, and `README.en.md` to document all 6 supported AI tools.

## [1.1.0] - 2026-12-31

### Added
- **Global Habits (`user_memories`)**: Added a new **全局习惯** tab inside **项目笔记** with 6 one-click presets (concise replies, Chinese communication, minimal diffs, run tests, use pnpm, don't delete existing files). Enabled habits are automatically injected into every copied Resume Pack, work briefing, and MCP context response. Added MCP tools `get_user_preferences` and `update_user_preference`.
- **Smart Auto-Sync & Pre-Copy Refresh**: Added periodic 75-second background sync, throttled window focus/show sync, automatic pre-copy sync for Quick Relay, and targeted `refreshSingleConversation` before building Resume Packs or answering MCP `get_conversation`.
- **Target-Aware Quick Relay & One-Click Header Button**: Upgraded top bar with the **一键接着聊** split button (remembering your last target tool), upgraded Quick Relay popup with top 5 recent chats + projects, live preview, keyboard shortcuts (`1`–`5` / `Enter` / `Esc`), and reliable main-process clipboard writes.
- **Windows Desktop Polish**: Added **开机自动启动** (`--hidden` minimized launch), rich dynamic tray menu (**复制最近进度**, **立即同步聊天记录**, live connected tool count), shortcut presets + conflict detection + **试一下浮窗**, parallelized **一键体检** with **一键修复**, backup directory/size/delete controls, and real-time update push events (`update:stateChanged`).
- **Auto-Discover Folders & Safe Disconnect**: Project onboarding and **关联文件夹** now suggest unregistered recent conversation folders for 1-click addition; **我的工具** supports safe inline **断开连接**, **重新扫描**, stale-config **一键修复**, and consistent tool ordering with monograms.
- **Decision Lifecycle & Notebook Auto-Save**: Added **标为已过时 / 恢复生效** for decisions, **已完成 / 已取消** task styling and collapsible archive section, 1.2s debounced auto-save, `Ctrl+S` save, and dirty-state tab/project protection.
- **Performance & Search Upgrades**: Added SQLite migration `0006` (12 missing performance indexes + `user_memories` + `decisions.status`), LRU statement cache, `SAVEPOINT` nested transactions, ZCode single-JOIN part loading, bounded header reads with subagent caching, atomic `ScanCache` writes, multi-word CJK/punctuation-safe FTS5 search, title ranking, `cwdPrefix`, and `content_json`-aware snippet slicing.

### Fixed
- **Codex Parser & Migration**: Fixed off-by-8 `threadIdFromFilename` regex (`0-00-00-` prefix breaking native titles), reset `bufTs` per assistant turn, bumped `PARSER_VERSION` to `codex-zcode-v3`, migrated corrupted stored IDs with collision dedup, and tracked sanitized DBs via `WeakSet`.
- **Safe Rules Merge & Adapter Hardening**: Replaced destructive `AGENTS.md`/`CLAUDE.md` overwrites with fenced `<!-- agent-switch:start/end -->` block merging, no-op skips preserving original `.bak` backups, Windows `renameSync` retries, shared BOM-safe `safeParseJson`, Codex TOML quoted-key/`.env` sub-table handling, DSH YAML `---`/`[] # comment` handling, Claude `CLAUDE_CONFIG_DIR`/shadowing detection, and Antigravity `dataDir` checks.
- **Security & Reliability**: Fixed `resolveWithin` sibling-prefix path traversal bypass, guarded `file-monitor` `error` events, capped `reportFileChange` hashing at 10 MB, serialized `restartMonitors` to prevent watcher leaks, hardened `restoreBackup` with `isImportRunning` guard + `PRAGMA quick_check` + automatic rollback, fixed `removeProject` orphan cleanup, fixed AUMID (`org.agentswitch.desktop`), and fixed infinite re-parse loops for empty or trailing-mtime files.
- **Renderer P0 Bugs**: Fixed project scope filter hiding `cwd`-matched chats, fixed error toasts showing a green checkmark, fixed false `"项目引导已就绪"` when 0 tools are installed, fixed Quick Relay hide-timer race & blur clipboard failure, fixed initial-mount onboarding flash, and eliminated user-visible technical jargon.

## [1.0.0] - 2026-12-29

### Changed (Breaking Rebrand)
- **Renamed Project to Agent Switch**: Renamed the GitHub repository (`loushurui93-art/agent-switch`), product name (**Agent Switch**), installer (`agent-switch-1.0.0-setup.exe`), executable (`agent-switch.exe`), Electron `appId` (`org.agentswitch.desktop`), workspace scope (`@agent-switch/*`), MCP server name (`agent-switch`), database filename (`agent-switch.db`), environment variables (`AGENT_SWITCH_*`), localStorage keys (`as.*`), and CSS animation classes (`.as-*`).
- **Renamed Project Directory to `.agent-switch/`**: New projects scaffold `.agent-switch/`. Existing projects that already contain `.agent-sync/` continue to be recognized, read, written, and monitored automatically.

### Added
- **Seamless Pre-1.0 Migration**:
  - First launch automatically migrates existing `@cross-agent-sync/desktop` SQLite database (`VACUUM INTO`, consolidating WAL pages), `app-prefs.json`, and backup snapshots into `@agent-switch/desktop` without deleting the legacy directory.
  - Reconnecting tools in **我的工具** automatically removes legacy `cross-agent-sync` (global and per-project) MCP entries across Antigravity, ZCode, Codex, DeepSeek Harness, and Claude Code.
  - Legacy `CAS_*` env vars, `cas.*` localStorage preferences, and `cross-agent-sync-*.db` backups remain recognized during upgrade.

## [0.5.4] - 2026-12-29

### Fixed
- **Multi-Agent Search Deduplication**: Added `dedupeByConversation` to `searchMessages` and desktop search so a single long conversation (e.g. Antigravity) can no longer crowd out matching conversations from Codex, ZCode, DeepSeek, or Claude. Fixed case-insensitive `[...]` snippet highlighting for short (`< 3` chars) queries.
- **Live Agent Filtering During Search**: Clicking any agent pill (`全部` / `反重力` / `Codex` / `DeepSeek` / `Claude` / `ZCode`) or switching scopes now dynamically filters and re-queries search results without resetting the search.

### Changed
- **Unified Search Ranking & Mode Toggle**:
  - Kept the **按项目 / 按时间** toggle visible during active searches.
  - **按项目** search mode shows matching project groups first (collapsible, keyword highlighted), followed by other matching conversations (title hits first, content hits after).
  - **按时间** search mode prioritizes **标题匹配** before **内容匹配**, prominently showing conversation titles and matching keywords.

## [0.5.3] - 2026-12-29

### Added
- **New Option B App Icon**: Replaced `build/icon.png`, `resources/icon.png` (`512×512`), `build/icon.ico` (6 sizes: `16–256`), `build/icon.icns` (`16–512`), and the in-app sidebar `BrandMark` with the CC-Switch-inspired warm paper-white rounded squircle & 3-color star-wheel vector icon. Enabled the window/taskbar icon across Windows too.
- **Complete Project Notes Delivery**:
  - `get_work_briefing` and copied Resume Context Packs now include `rules`（编写习惯与必须遵守的规矩）, `architecture`（结构说明）, recent `decisions`（定下的决定）, and `todo` tasks (while automatically skipping untouched blank template sections).
  - MCP `get_project_context` now returns `rules` by default alongside `overview`, `architecture`, and `development-state`.

### Fixed
- **SQLite Concurrency Safety**: Added `PRAGMA busy_timeout = 5000` and `PRAGMA synchronous = NORMAL` to prevent `SQLITE_BUSY` errors when the desktop app and multiple MCP servers access the database concurrently.
- **Backup Restore Hardening**: Validated backup filenames against path traversal, switched pre-restore snapshots to `VACUUM INTO` (preserving WAL pages), and cleared stale `-wal`/`-shm` sidecars before restoring.
- **Single-Instance Lock & Update Restart**: Added `requestSingleInstanceLock()` (`second-instance` focuses the main window) and called `markQuitting()` inside `update:install` so `minimizeToTray` can no longer intercept an in-app update restart.
- **Live File Watchers**: Creating or removing a project now immediately refreshes file monitors without requiring an app restart.
- **UI & Dark-Mode Polish**: Added theme-aware dark-mode contrast tokens for agent badges, refreshed `QuickRelayPopup` theme/projects on window focus, added `Esc` to close the conversation reader drawer, updated stale `doctor` hints (`接力台` / `项目笔记` / `我的工具`), and surfaced a clear hint on `我的工具` when the active project has not written its guidance file yet.

## [0.5.2] - 2026-12-29

### Fixed
- **Thorough Codex Boilerplate Cleaning**:
  - Expanded `cleanCodexUserText` to strip `<turn_aborted>`, `<permissions instructions>`, `<collaboration_mode>`, `<subagent_notification>`, `<appshot>` / `# Applications mentioned by the user:`, guardian approval prompts, attachment preambles (`Distinguish instructions...` / `My request:`), and unwrap `<send_user_message_question_reply>` JSON into plain user answers.
  - Bumped `PARSER_VERSION` to `codex-zcode-v2` and included parser version & title in `sourceHash` so legacy on-disk Codex sessions automatically re-parse clean messages, titles, `cwd`, and timestamps.
  - Added `sanitizeStoredCodexConversations` running on startup and after global sync so already-imported legacy Codex rows (including ones whose original rollout file was removed) are automatically cleaned.

### Changed
- **Confirm Before Downloading Updates**:
  - Clicking **检查更新** now checks only (`autoDownload = false`) and prompts the user with **立即下载** / **暂不下载** / **查看更新内容** before starting the download, with a progress bar and persisted download state when revisiting Settings.

## [0.5.1] - 2026-12-29

### Added
- **Collapsible Project-Grouped Relay View**:
  - Added a **按项目 / 按时间** toggle on `接力台` (defaults to **按项目**, preference persisted in `localStorage`).
  - **按项目** groups conversations across all agents by managed project or workspace folder, ordered by latest conversation time; click any project row to collapse or expand its conversations, with a **全部收起 / 全部展开** shortcut.
  - Standalone conversations without a project directory are grouped under the **对话** section at the bottom.
  - **按时间** flattens the list and sorts strictly newest-to-oldest with friendly project badges.
- **Friendly ZCode Workspace Name Resolution**: Added read-only `readZcodeProjectNames` reading `~/.zcode/v2/tasks-index.sqlite` and exposed via `conv:workspaceNames` IPC so ZCode UUID workspaces display their real project names (preferring active projects over deleted ones).

## [0.5.0] - 2026-12-29

### Added
- **Smart Work Briefing & Passive Fallback Relay (Sprint 1)**:
  - New `get_work_briefing` MCP tool (15th tool) and desktop `conv:briefing` / `conv:quickRelay` APIs returning project overview, development state, live Git status, active tasks, key decisions, recent conversation pointers, and either the latest handoff or an automatic **passive fallback snapshot** from recent chat turns + uncommitted changes.
  - Database migration `0005_sprint1_rich_handoff.sql` extending `handoffs` with `git_branch`, `git_head_sha`, `dirty_files_json`, `open_questions_json`, `verification_status`, and `source_conversation_id`.
  - Upgraded `create_handoff` to auto-attach live Git snapshot and latest project conversation via `createRichHandoff`.
- **System Tray & Global Quick-Relay Popup**:
  - Persistent `app-prefs.json` storing `theme`, `minimizeToTray`, and `quickRelayShortcut` (defaults to `Alt+Shift+C`).
  - System tray icon with close-to-tray support and a frameless always-on-top Quick-Relay popup (`#quick-relay`) to copy project progress for any target AI in one click (OS integrations stay disabled under `CAS_E2E_DIR`).
- **One-Click Connect All Tools**: Added `agents:connectAll` so users can connect every detected AI tool at once.
- **Decisions UI**: Added plain-language `定下的决定` creation and list inside `项目笔记`.

### Changed
- **Warm Paper-White Zero-Jargon UI Overhaul**:
  - Redesigned the entire desktop renderer in a warm paper-white aesthetic (`#FAF9F7` / `#F2F0EB` / `#FFFFFF` / `#0F766E`) with a 1-click Dark theme toggle and `lucide-react` SVG icons throughout (replacing emoji glyphs).
  - Simplified navigation to 3 primary views (`接力台`, `项目笔记`, `我的工具`) plus bottom `设置`, a persistent top-bar project switcher, and a prominent `换个 AI 接着聊` primary action button.
  - Removed technical jargon from visible UI copy and replaced the onboarding flow with a concise 2-step wizard.
  - Trimmed generated `AGENTS.md` protocol to a compact (< 2 KB) instruction set pointing agents to `get_work_briefing` and `create_handoff`.

## [0.4.1] - 2026-12-13

### Changed
- **Streamlined 4-View Navigation**: Consolidated the 8-item sidebar into 4 primary views (`会话`, `项目记忆`, `Agent 接入`, `设置`) with a persistent sidebar project switcher (`＋` button and project dropdown).
- **Default Global Conversations Landing**: App launch and the `会话` view now always open on **全部历史流** by default instead of hiding unlinked Antigravity / DeepSeek Harness sessions behind the active project's directory filter. Unified the header action to **同步全部会话** with optional scoped directory/keyword import collapsed under project scope.
- **Unified `项目记忆` Workspace**: Merged Dashboard, Projects, Context docs, Tasks, and Files into tabbed sub-views (`概览与交接`, `共享文档`, `任务清单`, `项目管理`) with collapsible recent file change events.

### Added
- **Inline MCP Connectivity Check**: Added a **测试 MCP 连通** button directly on the `Agent 接入` page so users can verify real STDIO MCP handshakes per agent right after configuring.

## [0.4.0] - 2026-12-13

### Added
- **Antigravity (`antigravity`) Support**:
  - New `@cross-agent-sync/adapter-antigravity` package writing global MCP config to `~/.gemini/config/mcp_config.json` (safely handling 0-byte fresh installs) and sharing `AGENTS.md` project rules.
  - New read-only conversation source reading `~/.gemini/antigravity/conversation_summaries.db` and `brain/<id>/.system_generated/logs/transcript_full.jsonl` / `transcript.jsonl`, automatically excluding subagent threads, extracting `<USER_REQUEST>` prompts, and collapsing tool calls/outputs.
- **DeepSeek Harness (`deepseek-harness`) Support**:
  - New `@cross-agent-sync/adapter-deepseek-harness` package updating `~/.dsh/cordis.patch.yml` via surgical comment-fenced YAML edits (preserving user `!!js` expressions and emitting `[]` when empty to satisfy Cordis boot validation) and sharing `AGENTS.md` project rules.
  - New read-only conversation source with RFC 8878 multi-frame Zstandard decoding for `sessions/*/*/session(.vN)?.jsonl(.zstd)?` plus optional `storages/session_projcache.json`, excluding delegated subagent sessions and non-user system injections.
- **Enhanced Resume Context Pack**: Automatically includes `会话 ID` (`conversation_id`) in the source header and appends a footer hint instructing the receiving agent to query earlier discussion details or tool outputs via `cross-agent-sync`'s `search_conversations` / `get_conversation` tools.
- **Desktop UI & MCP Hub Integration**: Added Antigravity and DeepSeek Harness badges, filter options, 5-agent project import summaries, onboarding/doctor support, and `CAS_ANTIGRAVITY_HOME` / `CAS_DSH_HOME` environment overrides.

## [0.3.0] - 2026-12-11

### Added
- **Single Global MCP Hub**: Unified the per-project MCP server setup into a single global `cross-agent-sync` MCP entry (14 tools) shared across ZCode, Codex, and Claude Code, with automatic `CLAUDE.md` support alongside `AGENTS.md` / `.zcode/rules.md`.
- **Live Incremental Sync Engine**: Automatic debounced file watcher (`live-sync.ts`) and migration `0004_stage1_global_conv.sql` keeping global conversations and project state synced in the background without manual refreshes.
- **Global Conversation Feed**: Upgraded the desktop UI to show a unified global conversation feed with asynchronous sync (`syncAllConversationsAsync`), project assignment (`assignConversationProject`), and XSS-safe Markdown rendering (`MarkdownView.tsx`).
- **One-Click Resume Context Pack**: Generate structured handoff context packs (`resume-pack.ts`) directly from conversations to resume work seamlessly across agents.

### Fixed
- **Standalone Packaged MCP Bundle**: Bundled `@modelcontextprotocol/sdk`, `zod`, and transitive JS dependencies into `packages/mcp-server/dist/start.js` with an ESM `createRequire` banner and `dist/package.json` (`{"type":"module"}`), resolving `ERR_MODULE_NOT_FOUND` in packaged Windows installs.
- **Auto-Updater Edge Cases**: Corrected `isNewer` prerelease comparison so stable releases outrank `-beta` prereleases, and attached an `error` listener to `autoUpdater` so updater failures surface cleanly in Settings.

## [0.2.7] - 2026-11-22

### Fixed

- **Native Codex titles** — Codex importer now prefers native registry
  titles from `~/.codex/state_5.sqlite` (`threads.title`, matching the Codex
  sidebar including AI-generated titles), falling back to the first
  substantive user sentence or `[附件] 文件名` for attachment-only threads.
- **Deeper boilerplate cleaning** — `cleanCodexUserText` now strips
  multiline `# Files mentioned by the user:` headers, `<user_instructions>`
  blocks, unclosed `AGENTS.md` instruction tails, and `<external_*>` signal
  tags, with blank-line normalization.
- **Upgrade tip** — Re-run「导入会话」after upgrading to rebuild previously
  imported titles and messages.

## [0.2.6] - 2026-11-20

### Fixed

- **会话可读性改造** — imported conversations now read like the agent's own UI:
  - Titles: stripped Codex boilerplate (`<environment_context>`, AGENTS.md
    instruction blocks, `# Files mentioned` headers). Attachment-only
    conversations are titled `[附件] 文件名`; normal ones use the first real
    user sentence; Claude Code keeps its ai-title.
  - Message bodies: Codex-injected environment/instruction/app-signal blocks
    removed from user messages — the transcript shows what the user actually
    typed.
  - Conversation detail view: user/assistant bubbles color-coded, fenced code
    blocks rendered monospace, `[tool …]` lines rendered as subdued chips.

## [0.2.5] - 2026-11-19

### Added

- **One-click in-app updates** — 检查更新 now auto-downloads the new version
  in the background (live percent bar), then offers 重启并安装 — no more
  manual installer downloads. quitAndInstall with run-after-install.

## [0.2.4] - 2026-11-19

### Added

- **Advanced import options** (Conversations page) — for sessions scattered
  across directories or with no project home:
  - extra scan directories (semicolon-separated) beyond the project root
  - title/first-message keyword filter (applies to extra-dir matches)
  - **导入全部历史（不限目录）** archive mode: pull every session from all
    three agents into the current project's searchable index
- The advanced section is now a clearly visible full-width toggle button.

## [0.2.3] - 2026-11-18

### Fixed

- **检查更新仍报错**（`Cannot set properties of undefined (setting 'autoDownload')`）— under
  the ESM main bundle, `import('electron-updater')` can hide the CJS `autoUpdater`
  export behind `default`; the import now resolves both shapes explicitly and
  throws a clear error if neither exists. Verified end-to-end in the real app:
  the button now completes with "已是最新版本（v0.2.2）" or a clean network error.
- The update check also runs in dev mode now (harmless, aids verification).

## [0.2.2] - 2026-11-18

### Fixed

- **"检查更新"崩溃**（`TypeError: Cannot read properties of undefined (reading 'code')`）— the
  updater IPC handlers returned a raw state object instead of the standard
  `{ok, data}` envelope every other handler uses; the renderer's envelope
  unwrapping then crashed. All updater handlers now return the envelope.
- **Reliable result** — the check now awaits `checkForUpdates()` and compares
  versions explicitly (prerelease-aware) instead of racing event callbacks.

## [0.2.1] - 2026-11-18

### Fixed

- **Conversation page filters now apply to the conversation list** (source +
  time), not only to full-text search results — previously the dropdowns
  appeared to do nothing unless a search query was entered.

### Changed

- Claude Code joins the import button and import summary (three sources).
- List shows a "filtered / total" count with an explicit empty-filter state.

## [0.2.0-beta.1] - 2026-11-17

Three agents, self-explaining first run, and self-maintenance.

### Added

- **Claude Code adapter** — project-level `.mcp.json` (per-project server
  name), `CLAUDE.md` as an `@AGENTS.md` importer, conversation importer
  (`~/.claude/projects/**`, sidechains & thinking filtered).
- **Auto conversation import** — at startup and after project creation;
  codex scan cache (mtime+size) + already-imported pre-filter; force
  re-import replaces conversations whose source grew.
- **First-run onboarding wizard** — welcome → pick project → one-click
  agent connect → done.
- **Health self-check (doctor)** — environment, agent detection, MCP
  config, and a real MCP handshake per agent (Settings page).
- **Search filters** — by agent and time range.
- **Dashboard latest-handoff card**.
- **Context template presets** — generic / frontend / backend / research.
- **Conflict resolution UI** — "keep external edits" or "keep my edits"
  (explicit, audited force-save).
- **In-app update check** — against GitHub Releases (Settings page;
  packaged builds only).
- **Release automation** — tag-triggered Windows installer + GitHub
  Release with SHA-256.

### Changed

- Agent list in onboarding/doctor/status is now driven by the adapter
  registry (three agents: ZCode, Codex, Claude Code).

## [0.1.0-beta.1] - 2026-11-16

First public beta. Local-first shared workspace for ZCode ⇄ Codex.

### Added

- **Projects**: import local directories; per-project `.agent-sync/` scaffold
  (overview / architecture / development-state / rules + tasks + handoffs).
- **Context Manager**: Markdown as the single source of truth, SQLite index
  with version + content hash; external edits are detected and never
  silently overwritten; atomic saves.
- **Tasks**: statuses (todo/in_progress/blocked/done/cancelled) with
  optimistic locking (`expected_version`).
- **MCP Server** (10 tools, STDIO, per-project binding, agent-attributed
  audit trail): `list_projects`, `get_project_context`, `search_context`,
  `get_current_tasks`, `create_task`, `update_task`, `record_decision`,
  `create_handoff`, `get_latest_handoff`, `report_file_change`.
  Verified end-to-end: Codex writes a handoff → ZCode reads it and creates
  tasks (both directions work).
- **Agent onboarding**: guarded config writers for ZCode (user-level
  `~/.zcode/cli/config.json`, per-project server name) and Codex
  (per-project `[mcp_servers.*]` section in `~/.codex/config.toml`) —
  plan → diff preview → confirm (content-hash guarded) → backup → atomic
  write. Legacy entries are cleaned up; removing a project removes its MCP
  entries.
- **Conversation import**: read-only importers for ZCode (`db.sqlite`,
  injected-context filtered) and Codex (rollout JSONL, plain + zstd);
  dedup by agent + external id + source hash; FTS5 (trigram, CJK-friendly)
  full-text search with short-query fallback.
- **File monitoring**: chokidar watcher per project with ignore rules
  (build dirs, secrets, `.agent-sync/`) and per-path debounce; events land
  in `file_events` (system-attributed; agent claims come via MCP).
- **Git (read-only)**: branch, dirty state, changed files, recent commits.
- **Backup / restore**: `VACUUM INTO` snapshots; pre-restore safety
  snapshot; restore from the Settings page.
- **Packaging**: electron-builder Windows build; migrations and the bundled
  MCP server ship as extraResources.
- CI on GitHub Actions (typecheck + lint + 53 unit tests + build);
  Playwright E2E (5 flows incl. restart persistence).

### Security notes

- All data stays on the machine (no network calls, no telemetry).
- Imported conversation content is treated as untrusted data.
- The Windows build is **unsigned** in this beta: expect a SmartScreen /
  Smart App Control prompt on first run; verify the SHA-256 in the release
  notes. See README for details.

### Known limitations

- V1 supports ZCode and Codex only (adapter interfaces are ready for more).
- Conversation import is one-way (into the unified index) by design — no
  lossy round-trips into the agents' private stores.
- Images/attachments in imported conversations are summarized as
  references, not rendered.
