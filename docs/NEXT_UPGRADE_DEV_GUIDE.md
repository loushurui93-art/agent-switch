# Cross-Agent Sync 下一步升级开发指导文档

> **核心目标**：让共享上下文**自己拼装、不腐烂**；让桌面软件**平时隐身、切换工具时点一下就能接力**。  
> **适用仓库**：`cross-agent-sync`（基于当前 Monorepo 结构：`packages/database`、`packages/core`、`packages/mcp-server`、`packages/conversation`、`packages/git-service`、`packages/adapters/*`、`apps/desktop`）

---

## 一、升级总览与设计原则

本次升级不追求堆砌黑盒 AI 功能，而是聚焦**个人开发者在 Codex、反重力（Antigravity）、Claude Code 等多工具间高频切换开发同一项目**的真实痛点，坚持四条红线：

1. **零外部 API 成本、免 Docker**：所有存储、同步、检索与向量能力均纯本地运行。
2. **明文可控、零黑盒**：核心项目记忆与全局个人习惯均以人类可读可改的 Markdown 为唯一正文源，SQLite 只做索引与结构化加速。
3. **不重复造轮子**：只做“项目动态上下文 + 跨工具历史对话 + 接力工作流”，代码 AST 与函数调用链交由可选搭档 `Codebase Memory MCP` 协同完成。
4. **控制协议体积**：自动写入项目根目录的 `AGENTS.md` 接力协议必须保持精简（严格远低于 Antigravity 的单文件 24 KB 限制），长内容一律留在 `.agent-sync/` 中按需通过 MCP 拉取。

---

## 二、共享上下文能力升级（5 大核心模块）

### 1. 一站式智能简报 `get_work_briefing` + 自动兜底快照（最高优先级）

**解决的问题**：新接手的 Agent 需要自己依次调用 `get_project_context`、`get_current_tasks`、`get_latest_handoff`、`list_recent_conversations`，费轮次、费 Token，且一旦用户上次忘了让前一个 Agent 写交接就“断片”。

- **核心能力设计**：
  - 新增只读 MCP 工具 `get_work_briefing({ project_path, budget?: 'compact' | 'detailed', include_conversations?: number })`。
  - 默认 `compact`（约 1500 tokens 上限）一次返回 7 块结构化拼盘：
    1. 项目定位与当前开发态摘要（`.agent-sync/context/overview.md` + `development-state.md`）
    2. 最新交接单（或**自动兜底快照**）
    3. 实时 Git 现场（当前分支、最近 5 条 commit、未提交改动文件列表）
    4. 仅 `in_progress` / `blocked` 状态的活跃任务
    5. 仅 `active` 状态的关键技术决策（标题 + 结论）
    6. 全局个人偏好精简摘要
    7. 最近 2~3 条跨 Agent 对话标题、来源工具、时间与 `conversation_id`（提示按需调 `get_conversation` 读原文）
  - **自动兜底快照（Passive Fallback Relay）**：
    - 触发条件：当前项目无显式 handoff，或最新一次会话/Git 改动时间明显晚于最后一条 handoff。
    - 生成逻辑：服务端自动抓取最近活跃 Agent 的最后 2~3 轮对话摘要（经过注入清洗，标记为参考数据）+ `git status --short` 改动清单，拼出 `fallback_handoff` 随简报返回。
- **工程落点**：
  - `packages/core/src/`：新增 `briefing.ts`（聚合 context、tasks、decisions、handoffs、git-service、conversation、user-memory，并实现按字符/Token 预算裁剪）。
  - `packages/mcp-server/src/`：注册 `get_work_briefing` 工具，保持原有 14 个工具向后兼容。
- **验收标准**：
  - 在 Codex 聊完且**不调 `create_handoff`** 直接关闭后，在反重力调用一次 `get_work_briefing`，能准确看到刚才在 Codex 讨论的主题、改动的文件和进行中的任务。

---

### 2. 双层记忆架构：项目记忆 + 全局个人记忆

**解决的问题**：当前记忆全部绑定在单个项目仓库（`.agent-sync/`），每开一个新项目都要重复向不同 Agent 交代个人习惯（如 Windows + PowerShell、pnpm、中文注释、代码品味）。

- **核心能力设计**：
  - **项目层（Project Memory）**：继续留在 `<repo>/.agent-sync/`，随代码仓库走，可进 Git。
  - **个人层（User Global Memory）**：存放在本机用户目录（如 `%APPDATA%/Cross-Agent Sync/user-memory/` 或 `~/.cross-agent-sync/user-memory/`），按主题拆成明文 Markdown（`style.md`、`environment.md`、`workflow.md`），仅本机私有，不进项目仓库。
  - 新增 MCP 工具：`get_user_preferences`（读）、`update_user_preference`（写，带审计日志）。
- **工程落点**：
  - `packages/database/migrations/`：新增 `user_memories` 表索引。
  - `packages/core/src/`：新增 `user-memory.ts`，负责读写本机 `user-memory/*.md` 并同步 SQLite。
  - `packages/mcp-server/src/`：暴露 `get_user_preferences` / `update_user_preference`，并接入 `get_work_briefing`。
- **验收标准**：
  - 在桌面端填好 3 条个人习惯后，新初始化任意一个本地仓库，Codex 与反重力调用 `get_work_briefing` 均可自动读到这 3 条习惯。

---

### 3. 防“记忆污染”：决策生命周期 + 独立踩坑库（Pitfalls）

**解决的问题**：旧技术方案被推翻后依然混在检索结果里误导新 Agent；跨工具开发时反复踩同一个环境坑或依赖坑。

- **核心能力设计**：
  - **技术决策生命周期**：
    - 给 `decisions` 增加 `status`（`active` | `superseded` | `deprecated`）、`superseded_by`、`tags_json`。
    - 升级 `record_decision`，支持传入 `supersedes_decision_id`：写入新决策时，自动将旧决策在 SQLite 和对应 `.md` 文件头部标记为 `superseded`，并记录取代关系。
    - `get_work_briefing` 与默认搜索**只返回 `active` 决策**，仅在显式传 `include_superseded: true` 时返回历史变更链。
  - **独立踩坑库（Pitfalls）**：
    - 在 `.agent-sync/pitfalls/` 下沉淀结构化踩坑记录（字段：`symptom` 现象、`root_cause` 根因、`fix` 解法、`related_files` 关联文件、`status`）。
    - 新增 MCP 工具 `record_pitfall`，同时让 `search_context` 默认覆盖踩坑库。
- **工程落点**：
  - `packages/database/migrations/`：扩展 `decisions` 表，新增 `pitfalls` 表（或复用文档索引表 + 类型区分）。
  - `packages/core/src/decisions.ts`：实现状态流转、自动标废与 Markdown Frontmatter 同步更新。
  - `packages/core/src/`：新增 `pitfalls.ts`。
- **验收标准**：
  - 记录决策 B 取代决策 A 后，简报和默认搜索不再出现决策 A；在桌面端点击一次「标为已废止」，对应 `.md` 文件和数据库状态同步变更。

---

### 4. 增强型交接单（Rich Handoff：自动附带代码现场）

**解决的问题**：当前 `handoffs` 只有 `summary`、`completed_tasks`、`next_steps` 三个手写文本字段，AI 容易漏写分支、改动文件或构建状态。

- **核心能力设计**：
  - 调用 `create_handoff` 时，由 Core **自动采集并写入客观现场**：
    - `git_branch`、`git_head_sha`、`dirty_files_json`（复用 `packages/git-service`）
    - `source_conversation_id`（自动匹配当前项目最近一条同 Agent 会话）
  - 增加可选结构化字段：`open_questions`（未决问题）、`verification_status`（如测试/构建是否通过）、`focus_files`（接手时优先看的文件）。
- **工程落点**：
  - `packages/database/migrations/`：扩展 `handoffs` 表字段。
  - `packages/core/src/handoffs.ts`：注入 `git-service` 与 `conversation` 查询逻辑，写入交接 Markdown 与 SQLite。
- **验收标准**：
  - Agent 只传 `summary` 和 `next_steps` 调 `create_handoff`，生成的交接单自动包含当前真实 Git 分支、未提交文件清单与来源会话 ID。

---

### 5. 可选本地语义搜索（FTS5 + 本地轻量 ONNX 向量）与生态协同

**解决的问题**：纯 SQLite FTS5 字面检索极快，但遇到同义词/换说法（如“端口占用” vs “服务起不来”）会漏召回。

- **核心能力设计**：
  - **默认层（始终启用）**：保留现有 FTS5 trigram 精确检索，保证安装包轻量、冷启动极快。
  - **可选语义增强层（设置里一键开启，零 API 成本）**：
    - 按需下载轻量中英双语量化 ONNX 模型（如 `bge-small-zh-v1.5` 或 `paraphrase-multilingual-MiniLM-L12-v2` 量化版）到 `userData/models/`。
    - 仅对高价值文本切片向量化（项目上下文、Active 决策、交接摘要、踩坑记录、清洗后的对话问答摘要），向量以 `Float32Array` BLOB 存入 SQLite `memory_embeddings` 表。
    - 检索时执行 **FTS5 + 向量余弦相似度双路召回**，通过 **RRF（倒数排名融合）+ 时间衰减** 排序；`search_context` / `search_conversations` 对外工具名不变。
  - **与 `Codebase Memory MCP` 协同**：
    - 在适配器检测逻辑中识别本机是否已配置 `Codebase Memory MCP`，若已存在，自动在生成的 `AGENTS.md` 接力协议中补充一句职责分工，避免 Agent 混淆两个 MCP。
- **工程落点**：
  - `packages/database/migrations/`：新增 `memory_embeddings` 表。
  - `packages/core/src/`：新增 `semantic-search.ts`（模型懒加载、后台异步建索引、RRF 融合）。
  - `packages/adapters/common/`：升级 `AGENTS.md` 模板生成逻辑。
- **验收标准**：
  - 关闭语义增强时功能 100% 正常无额外内存占用；开启后，用不同表述搜索历史排错经验，Top-3 能稳定命中目标记录。

---

## 三、零学习成本的软件操作逻辑设计（UX 重构）

核心体验目标：**消灭底层概念、隐藏配置细节、把最高频的“切工具接力”压到 0~1 次点击。**

### 1. 三层渐进式使用模式（80% 场景不用开主窗口）

| 使用层级 | 触发场景 | 用户操作 | 后台/系统配合 |
|---|---|---|---|
| **Level 0：平时隐形（80%）** | 正常在 Codex / 反重力间切换 | 关闭 Codex → 打开反重力直接说“同步进度接着做” | 后台静默同步 + `AGENTS.md` 协议驱动 AI 自动调 `get_work_briefing` |
| **Level 1：3 秒接力（15%）** | 想主动把现场/某条对话甩给另一个工具 | 点系统托盘图标或按全局快捷键（如 `Ctrl+Shift+H`）→ 点「一键复制给反重力」→ 粘贴 | Electron 主进程弹出迷你接力浮窗，自动选中最近活跃项目并生成精简接力包 |
| **Level 2：桌面驾驶舱（5%）** | 翻历史、手动改笔记、标废旧决定、管工具连接 | 打开主窗口操作 | 极简三入口视图，所见即所得编辑并实时同步 `.agent-sync/` |

- **工程落点**：
  - `apps/desktop/src/main/index.ts`：新增系统托盘（`Tray`）、后台最小化常驻选项、全局快捷键（`globalShortcut`，支持在设置中自定义或关闭以防冲突）与迷你接力窗口（`BrowserWindow` 轻量浮窗）。

---

### 2. 30 秒傻瓜式首次启动（Onboarding）

首次安装启动不再让用户面对空白页面或手动找 JSON：

1. **第 1 步：一键连上已装工具**
   - 启动即自动扫描本机 Codex、反重力、Claude Code、ZCode、DeepSeek Harness。
   - 展示清晰的工具列表 + 唯一主按钮 **「一键全部接通」**（自动备份旧配置 → 写入全局 MCP → 执行连通性验证 → 逐个亮绿灯）。
   - 隐藏配置文件路径与 STDIO 参数（折叠至「高级详情」）。
2. **第 2 步：自动推荐正在开发的项目**
   - 复用 `packages/conversation` 与各家适配器，扫描最近 7 天在 Codex / 反重力里活跃过的本地仓库路径，列成复选框清单（例如 `☑ cross-agent-sync`），用户打钩即可一键导入并初始化 `.agent-sync/`，同时支持直接拖入文件夹。
3. **完成提示**：用一句话告知用法——*“以后在 Codex 或反重力里，直接说‘同步一下进度接着做’即可。”*

- **工程落点**：
  - `apps/desktop/src/main/agents.ts` & `conversations.ts`：新增 `discoverRecentWorkspaces()`（从近期会话元数据去重提取有效本地 Git/项目路径）与 `connectAllDetectedAgents()`。
  - `apps/desktop/src/renderer/src/`：新增两步式引导弹窗组件 `OnboardingWizard.tsx`。

---

### 3. 主界面大瘦身：顶部项目锚点 + 3 个直觉入口

重构 `apps/desktop/src/renderer/src/App.tsx`，解决“项目切换器藏在左下角、二级 Tab 过深、术语偏底层”的问题：

- **顶部常驻栏**：
  - 左侧最显眼位置放 **项目切换下拉框 + 新建/导入按钮**；
  - 右侧放 **工具连通绿灯摘要** + 醒目的主按钮 **「⚡ 一键接力」**（支持快速选择目标工具，如“复制给反重力 / 复制给 Codex”）。
- **左侧主导航收敛为 3 页 + 底部设置**：
  1. **接力台（默认首页）**
     - **顶部「当前现场卡」**：一句话展示 *上次活跃工具 · 距今时间 · 当前 Git 分支 · 改动文件数* + 主按钮「一键接力」。
     - **下方「统一项目时间线」**：把原本分散的对话、交接单和文件变动合并成一条按时间倒序的动态流，顶部支持按工具标签（`全部` / `Codex` / `反重力` / `Claude Code`）筛选；任意对话卡片右上角直接提供 **「从这里续聊」** 按钮（点击即复制带 `conversation_id` 的轻量续聊包）。
     - 提供切换开关「查看全部项目历史」，兼容未建项目的全局检索需求。
  2. **项目大脑（原“项目记忆” 4 个子 Tab 卡片化整合）**
     - 4 个直觉分区，所见即所得点击即改：
       - **AI 必读摘要**（`overview.md` + `development-state.md`）
       - **待办与进度**（活跃任务轻量看板/勾选）
       - **已拍板的决定 & 踩坑记录**（每条带「生效中 / 已废止」标签，支持**一键标废**）
       - **我的全局习惯**（编辑跨项目个人偏好）
  3. **工具连接**
     - 每个 Agent 一张极简卡片：**状态绿灯 + 接入开关 / 一键修复**。
     - 配置被客户端更新冲掉时，顶部给出人话提示（如 *“反重力配置似乎被重置了，点此一键修复”*），彻底隐藏底层报错堆栈与 JSON 细节。

- **界面去技术术语规范**：
  - `上下文文档` → **AI 必读摘要 / 项目大脑**
  - `ADR 技术决策` → **已拍板的决定**
  - `Handoff 交接记录` → **接力记录 / 交接单**
  - `测试 MCP 连通（STDIO 握手）` → **检查连接状态（已连通 / 一键修复）**
  - `续聊上下文包` → **接力包（一键接力 / 从这里续聊）**

---

## 四、数据库增量迁移清单（`0005_context_upgrade.sql`）

在 `packages/database/migrations/` 下新增增量迁移，保持对现有 12 张表与 FTS5 的 100% 向后兼容：

- `decisions` 表新增：`status`（默认 `'active'`）、`superseded_by`、`tags_json`
- `handoffs` 表新增：`git_branch`、`git_head_sha`、`dirty_files_json`、`open_questions_json`、`verification_status`、`source_conversation_id`
- 新增 `pitfalls` 表：`id`、`project_id`、`symptom`、`root_cause`、`fix`、`related_files_json`、`status`、`updated_at`
- 新增 `user_memories` 表：`id`、`category`、`title`、`content`、`relative_path`、`status`、`updated_at`
- 新增 `memory_embeddings` 表：`id`、`project_id`、`source_type`、`source_id`、`chunk_text`、`embedding (BLOB)`、`model_id`、`updated_at`

---

## 五、分阶段开发执行路线（建议按序推进）

### Sprint 1（v0.5.0）：打通“无感接力”主干（优先级最高、体感变化最大）
- [ ] `database`：落库 `handoffs` 增强字段，写迁移与单元测试。
- [ ] `core` + `mcp-server`：实现 `get_work_briefing`（含无显式交接时的**自动兜底快照**）与 `create_handoff` 自动采集 Git 现场。
- [ ] `adapters/common`：升级自动注入的精简版 `AGENTS.md` 接力协议（严格控制在 2~4 KB 以内）。
- [ ] `apps/desktop`：重构主导航为「接力台 / 项目大脑 / 工具连接」，项目切换器移至左上角；上线系统托盘与全局快捷键迷你接力浮窗。

### Sprint 2（v0.6.0）：抗污染记忆体系 + 30 秒极简冷启动
- [ ] `database` + `core` + `mcp-server`：实现 `decisions` 生命周期与取代机制、`record_pitfall` 踩坑库、以及跨项目 `user-memory` 全局个人记忆。
- [ ] `apps/desktop`：实现 2 步极简 Onboarding（自动扫描一键接通 + 从近期会话自动推荐本地项目）；「项目大脑」支持一键标废旧决策与编辑全局个人习惯。

### Sprint 3（v0.7.0）：可选本地语义检索 + 生态协同
- [ ] `database` + `core`：实现按需下载本地 ONNX 模型、`memory_embeddings` 后台异步索引，以及 `FTS5 + Vector RRF` 混合检索。
- [ ] `adapters` + `apps/desktop`：在「工具连接」与设置中增加语义检索开关，以及 `Codebase Memory MCP` 自动检测与协同规则生成。
