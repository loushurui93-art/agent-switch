<div align="center">

<img src="docs/screenshots/logo.png" width="96" height="96" alt="Agent Switch Logo" />

# **Agent Switch**

**跨 AI 工具的本地优先接力助手 —— 一个项目，一份记忆，换个 AI 照样无缝接着聊。**

[![Release](https://img.shields.io/github/v/release/loushurui93-art/agent-switch?style=flat-square&color=0f766e&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/loushurui93-art/agent-switch/releases/latest)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0284c7?style=flat-square)](https://github.com/loushurui93-art/agent-switch/releases/latest)
[![Local-First](https://img.shields.io/badge/%E6%95%B0%E6%8D%AE-%E7%BA%AF%E6%9C%AC%E5%9C%B0%E4%B8%8D%E4%B8%8A%E4%BA%91-0f766e?style=flat-square)](#常见问题faq)
[![Agents](https://img.shields.io/badge/%E5%B7%B2%E6%94%AF%E6%8C%81-6%20%E6%AC%BE%E4%B8%BB%E6%B5%81%20AI-e4693b?style=flat-square)](#支持的-6-款主流-ai-工具)

**[📥 立即下载 Windows 安装包（v1.2.0）](https://github.com/loushurui93-art/agent-switch/releases/latest)** · [功能图解](#核心功能全景附实拍界面图解) · [3 分钟上手](#3-分钟极速上手指南) · [常见问题](#常见问题faq) · [English](README.en.md)

</div>

---

## **为什么需要 Agent Switch？**

相信很多人都用过 **CC Switch** 这类强大的模型切换工具——在同一个客户端里切模型非常顺手。

但如果你平时不只是切换模型，而是**同时用多个 AI 工具接力开发同一个项目**——比如用 **反重力（Antigravity）** 排查架构、用 **ZCode** 联调接口、用 **Codex** 补单测、用 **Claude Code**、**DeepSeek Harness** 或 **Kimi Code** 重构代码——很快就会遇到一个让人头疼的问题：

| 没有 Agent Switch 之前 | 用上 Agent Switch 之后 |
|---|---|
| ❌ 每个 AI 聊天记录散落各处，找不到上次聊到哪 | ✅ **自动汇总 6 款工具的全部本地聊天**，默认按项目归类 |
| ❌ 换个工具就要把背景、分支、规矩重新讲一遍 | ✅ **一键生成续聊包**，粘贴到新工具立刻接着干 |
| ❌ 频繁手写交接文档既麻烦，内容又容易漏 | ✅ 忘了写交接直接关窗口，也能**自动生成兜底快照** |
| ❌ AI 需要更早细节时，还要自己翻旧聊天复制粘贴 | ✅ 内置本地记忆服务，**AI 会自动调用 MCP 工具查完整历史** |
| ❌ 每次换工具都要重复嘱咐「用中文注释、别动线上配置」 | ✅ **项目笔记写一次**，所有 AI 自动读到并严格遵守 |

> **一句话总结**：**Agent Switch** 是一款**完全免费开源、纯本地存储、零学习成本**的桌面助手。不需要注册账号、不需要上传云端、也不需要记住任何专业术语——点一下就能让多个 AI 真正接力合作。

---

## **支持的 6 款主流 AI 工具**

| AI 工具 | 自动汇总本地聊天 | 一键连接共享记忆 | 共享项目笔记与规矩 |
|---|:---:|:---:|:---:|
| **反重力（Antigravity）** | ✅ 只读同步 | ✅ 全局连接 | ✅ 自动加载 `AGENTS.md` |
| **ZCode** | ✅ 只读同步 | ✅ 全局连接 | ✅ 自动加载 `AGENTS.md` |
| **Codex** | ✅ 只读同步（自动清洗模板噪音） | ✅ 全局连接 | ✅ 自动加载 `AGENTS.md` |
| **DeepSeek Harness** | ✅ 只读同步 | ✅ 全局连接 | ✅ 自动加载 `AGENTS.md` |
| **Claude Code** | ✅ 只读同步 | ✅ 全局连接 | ✅ 自动加载 `CLAUDE.md`（引用 `AGENTS.md`） |
| **Kimi Code** | ✅ 只读同步（兼容 v2 / 旧版） | ✅ 全局连接 | ✅ 自动加载 `AGENTS.md` |

> 🔒 所有聊天读取均为**只读模式**，绝不会修改或删除任何 AI 工具原本的聊天记录文件。

---

## **核心功能全景（附实拍界面图解）**

> *以下全部截图均来自 **Agent Switch v1.0.0** 真实界面，使用虚构示例项目拍摄。*

### **1. 接力台：六个 AI 的聊天自动聚到一起，按项目清晰分组**

打开温润纸白界面的 **接力台**，电脑里反重力、ZCode、Codex、DeepSeek、Claude、Kimi Code 的本地聊天记录已经自动汇总好了：

- **默认「按项目」展示**：同一项目的跨工具对话自动归到同一个文件夹下，**点一下项目名就能收起或展开**，右侧还能一键「全部收起 / 全部展开」；没有归属项目的零散对话，会自动收纳在底部的「对话」分区里。
- **随时切换「按时间」**：想看最近刚刚聊了什么？切到 **按时间**，所有对话严格按最新活跃时间从新到旧排列。
- **顶部「换个 AI 接着聊」**：右上角随时展开下拉菜单，一键带走当前项目进度，直接复制到目标工具即可开聊。

| **默认「按项目」折叠分组视图** | **「按时间」视图 + 顶部一键接力菜单** |
|:---:|:---:|
| <img src="docs/screenshots/01-relay-home.png" alt="接力台按项目视图" width="100%" /> | <img src="docs/screenshots/02-relay-time.png" alt="接力台按时间视图与换个AI接着聊菜单" width="100%" /> |

---

### **2. 秒级搜索：搜项目、搜标题、搜正文，随时按工具过滤**

再也不用在一堆聊天窗口里大海捞针：

- 输入关键词，**项目名称、对话标题、聊天正文**全部秒出结果，匹配片段自动高亮；
- 搜索前后都可以随时点击工具标签（**全部 / 反重力 / Codex / DeepSeek / Claude / ZCode**）实时过滤；
- **「按项目 / 按时间」切换按钮常驻不消失**，搜索时也能自由切换视图。

<p align="center">
  <img src="docs/screenshots/03-relay-search.png" alt="秒级搜索与工具过滤" width="88%" />
</p>

---

### **3. 一键「换个 AI 接着聊」+ 全局迷你浮窗 + 自动兜底快照**

这是 Agent Switch 最核心的体验——**让你换工具像复制粘贴一样简单**：

- **在主界面点开任意一条对话**：干净舒适的对话阅读抽屉，点一下 **「复制给别的 AI 接着聊」**，立刻打包好续聊包放到剪贴板；也可以点 **「记成进度小结」** 保存正式交接记录。
- **随时随地 `Alt + Shift + C` 唤出迷你浮窗**：不用切换回主窗口！不管你正在哪个软件里写代码，按下快捷键就能弹出小巧精致的 **快速换个 AI 接着聊** 浮窗，选好项目点一下目标 AI，进度立刻带走。
- **忘了写交接直接关窗口也没关系**：本地记忆服务会自动根据最近活跃会话和未提交的代码改动生成**兜底快照**，下次打开别的 AI 照样接得上。

| **对话抽屉 + 一键复制续聊包提示** | **全局快捷键 `Alt+Shift+C` 迷你浮窗** |
|:---:|:---:|
| <img src="docs/screenshots/04-relay-drawer.png" alt="对话详情抽屉" width="100%" /> | <img src="docs/screenshots/05-quick-relay.png" alt="Alt+Shift+C 快速接力浮窗" width="76%" /> |

**复制出来的「续聊包」里有什么？**
- 📌 **来源信息**：来自哪个 AI、哪条会话、工作目录与最近活跃时间
- 🌿 **实时代码现场**：当前 Git 分支、最近改动文件清单
- 📝 **项目共享规矩**：你在项目笔记里写下的**编写习惯、项目简介、结构说明、定下的决定与待办清单**
- 💬 **最近对话精华**：自动剔除杂乱的系统噪音，只保留核心讨论内容
- 🔗 **自动深挖指引**：末尾自动附上提示，**当 AI 需要更早的讨论细节或工具输出时，会自动调用本地 `agent-switch` MCP 工具查询原会话完整历史**，完全不需要你手打提示词让 AI 读项目！

---

### **4. 项目笔记：规矩写一次，所有 AI 自动读到并遵守**

以前换个 AI 就要重新交代「所有注释用中文」「金额别用浮点」「不要改线上配置」。现在把这些写进 **项目笔记** 就一劳永逸：

- **简介与进度**：项目简介、当前做到哪、结构说明、**编写习惯**（所有文件都以纯 Markdown 保存在项目目录的 `.agent-switch/` 下，清晰透明、支持 Git 管理；旧项目的 `.agent-sync/` 也会自动兼容识别）。
- **待办清单**：直观管理「待办 / 进行中 / 卡住了 / 已完成」，每个 AI 都能随时查看与更新任务状态。
- **自动共享**：无论是生成续聊包，还是 AI 通过本地记忆服务读取简报，都会自动带上你写下的规矩与待办——**写一次，反重力、ZCode、Codex、DeepSeek、Claude 全部共同遵守。**

| **项目笔记 · 编写习惯与规范** | **项目笔记 · 待办清单** |
|:---:|:---:|
| <img src="docs/screenshots/06-notebook-rules.png" alt="项目笔记编写习惯" width="100%" /> | <img src="docs/screenshots/07-notebook-tasks.png" alt="项目笔记待办清单" width="100%" /> |

---

### **5. 我的工具：一键连上本机全部工具，写入前自动备份原配置**

打开 **我的工具** 页面，软件会自动扫描你电脑里安装了哪些 AI 工具：

- 点一下 **「一键连上全部」**，就能把本地共享记忆服务自动接进全部已安装的 AI 工具；
- **安全放心**：每次写入或修改任何 AI 工具的配置文件前，都会先生成 `.agent-switch.bak` 备份，绝不粗暴覆盖；
- 从旧版 `Cross-Agent Sync` 升级过来的用户，点一次重新连接就会**自动清理旧配置并平滑切换**为 `agent-switch`。

<p align="center">
  <img src="docs/screenshots/08-tools-connect.png" alt="我的工具一键连上全部" width="88%" />
</p>

---

### **6. 温润浅色 & 深色夜间双主题、后台托盘与纯本地隐私**

白天用温润护眼的纸白主题，晚上写代码一键切换到深邃舒适的深色夜间模式；平时关闭窗口会安静留在系统托盘里随时待命，设置页里还内置了 **软件更新检查、一键体检、数据备份与恢复**。

| **深色夜间模式 · 接力台** | **设置页 · 外观、更新、一键体检与备份** |
|:---:|:---:|
| <img src="docs/screenshots/10-relay-dark.png" alt="深色夜间模式接力台" width="100%" /> | <img src="docs/screenshots/09-settings-doctor.png" alt="设置页与一键体检" width="100%" /> |

---

## **3 分钟极速上手指南**

### **第一步：下载与安装**

1. 前往 **[GitHub Releases 最新版页面](https://github.com/loushurui93-art/agent-switch/releases/latest)**，下载 **`agent-switch-1.0.0-setup.exe`**。
2. 双击安装（当前测试版暂未购买代码签名证书，如 Windows SmartScreen 弹出提示，点击 **「更多信息 → 仍要运行」** 即可；如需核对安全性，可在 Release 页面对比文件 `SHA-256` 校验值）。
3. 后续有新版本时，直接在软件「设置 → 软件更新」里点击 **检查更新**，软件会先询问你是否下载，再由你决定是否重启升级。

### **第二步：首次打开，点两下就能用**

1. 新手引导会自动识别你电脑上已安装的 AI 工具，点击 **「一键全部连上」**；
2. 选择一个你常开发的本地项目文件夹（也可以先跳过，直接浏览全部汇总聊天）。

### **第三步：日常跨 AI 接力实战（以「反重力 → ZCode」为例）**

1. 正常在 **反重力（Antigravity）** 里开发、改代码、聊需求；
2. 做到一半想换 **ZCode** 继续，**直接关闭反重力窗口也没关系**；
3. 按下全局快捷键 **`Alt + Shift + C`**，在迷你浮窗里选好项目，点击 **「复制给 ZCode」**；
4. 打开 **ZCode** 新对话，**`Ctrl + V` 粘贴发送**——项目背景、分支进度、编写习惯和刚才聊的内容瞬间接上！如果需要更早的细节或工具输出，AI 会**自动调用 `agent-switch` MCP 工具**读取完整历史，你不用手打任何提示词。

---

## **常见问题（FAQ）**

**Q：我的聊天记录和代码会上传到云端吗？**
> **绝对不会。** Agent Switch 无需登录账号、没有任何云端服务器，所有汇总索引和项目笔记均使用 SQLite 与 Markdown 纯本地保存在你的电脑上（`%APPDATA%\@agent-switch\desktop\` 与项目目录内的 `.agent-switch/`）。

**Q：我需要先在软件里学什么 `create_handoff`、`get_work_briefing` 这些命令吗？**
> **完全不需要。** 那些只是写给 AI 工具自己看的内部接口名。你平时只要照常用自然语言聊天、或者直接点一下「换个 AI 接着聊」复制粘贴过去，支持 MCP 的 AI 工具会自己按需探索和调用。

**Q：如果我忙完直接关窗口，忘了生成交接小结怎么办？**
> **照样能接上。** Agent Switch 的本地记忆服务支持「自动兜底快照」——发现最新聊天比上次交接更新、或工作区有未提交改动时，会自动把最近几轮核心对话和 Git 状态打包给下一个 AI。

**Q：从旧版 `Cross-Agent Sync`（v0.5.x）升级到 `Agent Switch v1.0.0`，数据会丢吗？**
> **不会。** 由于 v1.0.0 升级了应用名与仓库名，首次请手动下载安装一次 `agent-switch-1.0.0-setup.exe`：
> 1. 打开后会自动将旧版数据库、主题偏好与备份**无损迁移**过来（不会删除旧目录）；
> 2. 项目里原有的 `.agent-sync/` 文件夹会继续自动兼容识别；
> 3. 去「我的工具」点一次 **「一键连上全部」**，会自动清理旧的 `cross-agent-sync` 配置并换成 `agent-switch`。

**Q：修改了 AI 工具的配置文件，会不会把我自己原来的 MCP 设置弄丢？**
> **不会。** Agent Switch 采用精准合并写入策略，只会更新自己的条目，保留你原有的其他服务与注释；且每次写入前都会生成 `.agent-switch.bak` 备份文件。

---

## **本地开发与项目文档**

环境要求：**Node.js ≥ 22**、**pnpm 11**。

```bash
git clone https://github.com/loushurui93-art/agent-switch.git
cd agent-switch
pnpm install

pnpm dev                                  # 启动桌面应用（开发模式）
pnpm test                                 # 运行全仓单元测试（Vitest）
pnpm typecheck && pnpm lint               # 全仓类型检查与代码规范检查
pnpm --filter @agent-switch/desktop e2e   # 运行 Playwright 端到端测试（5 条核心流程）
```

**延伸文档：** [更新日志 (CHANGELOG)](CHANGELOG.md) · [系统架构](docs/ARCHITECTURE.md) · [MCP 接口文档](docs/MCP_API.md) · [数据库说明](docs/DATABASE.md) · [安全与隐私设计](docs/SECURITY.md)

---

## **开源许可**

基于 [MIT License](LICENSE) 开源，欢迎 Star、提 Issue 或参与贡献！
