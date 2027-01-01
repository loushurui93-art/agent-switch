<div align="center">

<img src="docs/screenshots/logo.png" width="96" height="96" alt="Agent Switch Logo" />

# **Agent Switch**

**Local-first cross-agent relay workspace — one project, one shared memory across every AI coding tool.**

[![Release](https://img.shields.io/github/v/release/loushurui93-art/agent-switch?style=flat-square&color=0f766e)](https://github.com/loushurui93-art/agent-switch/releases/latest)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0284c7?style=flat-square)](https://github.com/loushurui93-art/agent-switch/releases/latest)
[![Local-First](https://img.shields.io/badge/Storage-Local%20Only-0f766e?style=flat-square)](#faq)
[![Agents](https://img.shields.io/badge/Agents-6%20Supported-e4693b?style=flat-square)](#supported-ai-agents)

**[Download Windows Installer (v1.2.0)](https://github.com/loushurui93-art/agent-switch/releases/latest)** · [Features](#features--screenshots) · [Quick Start](#3-minute-quick-start) · [FAQ](#faq) · [简体中文](README.md)

</div>

---

## **Why Agent Switch?**

Tools like **CC Switch** make switching models inside a single client effortless. But when you switch between **entire AI coding agents** on the same repository — **Antigravity**, **ZCode**, **Codex**, **DeepSeek Harness**, **Claude Code**, and **Kimi Code** — every tool keeps its own isolated chats, rules, and memory.

| Before Agent Switch | With Agent Switch |
|---|---|
| ❌ Chats scattered across 6 different tools | ✅ **All local conversations unified**, grouped by project by default |
| ❌ Re-explain context, branch, and rules on every switch | ✅ **One-click Resume Pack** — paste and pick up right where you left off |
| ❌ Writing manual handoff docs is tedious and error-prone | ✅ **Automatic fallback snapshots** even if you close a window without handing off |
| ❌ Manually copying old messages when an AI needs history | ✅ Built-in local MCP server lets agents **query full history automatically** |
| ❌ Repeating coding rules in every new session | ✅ **Write project rules once**; every connected agent reads and follows them |

**Agent Switch** is free, open-source, 100% local-first, and designed with zero jargon so you can connect your tools and start relaying in minutes.

---

## **Supported AI Agents**

| Agent | Read-Only Chat Sync | One-Click MCP Connect | Shared Project Rules |
|---|:---:|:---:|:---:|
| **Antigravity** | ✅ | ✅ Global | ✅ `AGENTS.md` |
| **ZCode** | ✅ | ✅ Global | ✅ `AGENTS.md` |
| **Codex** | ✅ (boilerplate cleaned) | ✅ Global | ✅ `AGENTS.md` |
| **DeepSeek Harness** | ✅ | ✅ Global | ✅ `AGENTS.md` |
| **Claude Code** | ✅ | ✅ Global | ✅ `CLAUDE.md` (`@AGENTS.md`) |
| **Kimi Code** | ✅ (v2 & legacy) | ✅ Global | ✅ `AGENTS.md` |

All conversation imports are strictly **read-only** — original agent logs are never modified.

---

## **Features & Screenshots**

> *All screenshots below were captured from the real **Agent Switch v1.0.0** desktop app using isolated fictional demo projects.*

### **1. Relay Hub — All 6 Agents Unified & Grouped by Project**

Every local chat across Antigravity, ZCode, Codex, DeepSeek, Claude, and Kimi Code is aggregated into one calm, warm paper-white workspace. Switch between collapsible **Project** groups and strict newest-first **Time** order, or click the top-right relay button anytime.

| **Default Project-Grouped View** | **Time View & Quick Relay Menu** |
|:---:|:---:|
| <img src="docs/screenshots/01-relay-home.png" alt="Relay Hub project view" width="100%" /> | <img src="docs/screenshots/02-relay-time.png" alt="Relay Hub time view" width="100%" /> |

### **2. Fast Cross-Agent Search with Live Filters**

Search across project names, conversation titles, and message contents with highlighted snippets. Filter live by agent pill before or after searching, while keeping the **Project / Time** toggle visible.

<p align="center">
  <img src="docs/screenshots/03-relay-search.png" alt="Fast search and filtering" width="88%" />
</p>

### **3. One-Click Relay, Global Popup (`Alt+Shift+C`) & Fallback Snapshots**

Open any conversation drawer to copy a clean Resume Pack in one click, or press **`Alt + Shift + C`** from anywhere to summon the floating Quick-Relay popup. Forgot to write a handoff before closing your editor? Agent Switch builds an **automatic fallback snapshot** from recent chat turns and uncommitted Git changes.

Every copied Resume Pack includes project context, Git branch & dirty files, coding rules, decisions, open tasks, cleaned recent turns, and an automatic instruction pointing the receiving AI to query full history via the local **`agent-switch`** MCP server when deeper context is needed.

| **Conversation Drawer & One-Click Copy** | **Global `Alt+Shift+C` Quick-Relay Popup** |
|:---:|:---:|
| <img src="docs/screenshots/04-relay-drawer.png" alt="Conversation drawer" width="100%" /> | <img src="docs/screenshots/05-quick-relay.png" alt="Quick-relay popup" width="76%" /> |

### **4. Project Notebook — Write Rules Once, Shared Everywhere**

Keep your project overview, current state, architecture, coding rules, architectural decisions, and todo tasks in clean Markdown files under `.agent-switch/` (with automatic compatibility for legacy `.agent-sync/` folders).

| **Coding Rules & Conventions** | **Task List** |
|:---:|:---:|
| <img src="docs/screenshots/06-notebook-rules.png" alt="Project rules" width="100%" /> | <img src="docs/screenshots/07-notebook-tasks.png" alt="Task list" width="100%" /> |

### **5. One-Click Tool Onboarding with Automatic Backups**

Agent Switch detects installed agents on your machine and connects them with a single click. Every config edit creates an `.agent-switch.bak` backup first and preserves unrelated entries and comments verbatim.

<p align="center">
  <img src="docs/screenshots/08-tools-connect.png" alt="One-click connect tools" width="88%" />
</p>

### **6. Light & Dark Themes, System Tray & Built-in Health Check**

Switch cleanly between warm paper-white and dark mode, minimize to the system tray, check for updates (confirm before downloading), run live MCP handshake diagnostics, and create/restore SQLite backups.

| **Dark Mode Relay Hub** | **Settings, Updates, Diagnostics & Backups** |
|:---:|:---:|
| <img src="docs/screenshots/10-relay-dark.png" alt="Dark mode" width="100%" /> | <img src="docs/screenshots/09-settings-doctor.png" alt="Settings page" width="100%" /> |

---

## **3-Minute Quick Start**

1. **Install**: Download `agent-switch-1.0.0-setup.exe` from **[Latest Release](https://github.com/loushurui93-art/agent-switch/releases/latest)** (unsigned beta — click *More info → Run anyway* if SmartScreen prompts; SHA-256 is published in the release notes).
2. **Connect**: Click **Connect All** in the onboarding wizard and optionally add your project folder.
3. **Relay**: Finish work in **Antigravity**, close the window, press **`Alt + Shift + C`**, copy for **ZCode**, and paste — your context, rules, and progress resume immediately.

---

## **FAQ**

- **Does anything leave my computer?** No. Zero accounts, zero cloud upload; everything lives locally in SQLite and Markdown (`%APPDATA%\@agent-switch\desktop\` and `.agent-switch/`).
- **Do I need to memorize MCP tool names?** No. Agents discover and invoke `agent-switch` MCP tools automatically when needed.
- **Upgrading from `Cross-Agent Sync` v0.5.x?** Install `agent-switch-1.0.0-setup.exe` once. Your database, preferences, and backups migrate automatically, existing `.agent-sync/` folders stay compatible, and reconnecting in **My Tools** cleans up legacy `cross-agent-sync` MCP entries.

---

## **Development**

Requires **Node.js ≥ 22** and **pnpm 11**.

```bash
git clone https://github.com/loushurui93-art/agent-switch.git
cd agent-switch
pnpm install

pnpm dev                                  # run desktop app in dev mode
pnpm test                                 # run workspace unit tests (Vitest)
pnpm typecheck && pnpm lint               # typecheck & lint all packages
pnpm --filter @agent-switch/desktop e2e   # run Playwright E2E suite (5 flows)
```

**Docs:** [CHANGELOG](CHANGELOG.md) · [Architecture](docs/ARCHITECTURE.md) · [MCP API](docs/MCP_API.md) · [Database](docs/DATABASE.md) · [Security](docs/SECURITY.md)

## **License**

MIT
