# Cross-Agent Sync 升级规划：更强大的共享上下文与零学习成本接力体验

> 适用版本基线：`v0.4.1`（已支持 Codex、Antigravity、Claude Code、ZCode、DeepSeek Harness，具备 `.agent-sync/` Markdown 上下文、SQLite FTS5 会话检索与 14 个全局 MCP 工具）  
> 目标定位：从“需要人去管理的跨 Agent 记忆工具”，升级为**“平时感觉不到存在、切换工具时 3 秒无缝接力”的本地优先跨 Agent 协作中枢**。

---

## 核心升级理念

目前 `v0.4.1` 已经打通了最难的底层壁垒（多厂商原生会话只读同步 + 本地明文 Markdown 上下文 + 全局 MCP），但在实战高频切换（如 **Codex ↔ 反重力**）时，仍有两大体验瓶颈：

1. **上下文“够全但不够聪明”**：新接手的 Agent 需要分多次调工具才能拼齐项目现状；缺少语义检索（换个词就搜不到）；旧决策被推翻后没有“已废止/被取代”标记；缺少跨项目的个人习惯记忆。
2. **软件“功能全但心智偏工程化”**：用户打开桌面端要先理解“会话 / 项目记忆 / 共享文档 / 任务清单 / MCP 握手”等概念，项目切换器藏在左下角，跨工具接力缺少一个一眼就能点到的主动作。

本次升级围绕两条主线展开：
- **内核升级**：让上下文**自动拼装、能防污染、懂语义、带个人习惯**，且继续坚持 **Local-first、免 Docker、免外部 API Key、人可读可改**。
- **交互重构**：建立**“三层渐进式交互”**，让 80% 的日常切换根本不用打开桌面端，需要手动介入时 1 次点击完成接力。

---

## 一、共享上下文能力升级方案

### 1.1 一站式智能简报工具：`get_work_briefing`（最高优先级）

**现状痛点**：现在新 Agent 进入项目，需要分别调用 `get_project_context`、`get_current_tasks`、`get_latest_handoff`、`list_recent_conversations`，既费轮次和 Token，又依赖 Agent 自觉按顺序调全。

**升级方案**：新增一个高内聚只读 MCP 工具 `get_work_briefing`，支持按 Token 预算（如默认 `compact` 约 1500 tokens / `detailed` 约 4000 tokens）**一次调用返回接力所需的完整拼盘**：

1. **项目核心定位与当前开发态**（来自 `.agent-sync/context/overview.md` 与 `development-state.md` 的摘要）
2. **最新交接记录**（或**自动兜底快照**，见下条）
3. **实时代码现场（Live Git Snapshot）**：当前分支、最近 5 条 commit、未提交的改动文件列表（复用现有 `packages/git-service`）
4. **进行中 / 被阻塞任务**（仅返回 `in_progress` 和 `blocked` 状态，避免把几十条已完成任务塞进上下文）
5. **当前生效的关键决定（Active ADRs）**：仅返回状态为 `active` 的决策标题与一句结论
6. **全局个人偏好摘要**：来自用户级记忆（如回复语言、包管理器习惯、Windows/PowerShell 环境约束）
7. **最近 2~3 条跨 Agent 对话标题与会话 ID**：提示 Agent 如需细节再按需调 `get_conversation`

> **关键机制——“忘了交接也不断片”的自动兜底快照（Passive Fallback Relay）**：  
> 如果用户在 Codex 里写完代码直接关了窗口，**忘记让 Codex 调用 `create_handoff`**，当反重力调用 `get_work_briefing` 时，服务端自动检测到：*“最近一次活跃在 Codex（12 分钟前），当前工作区改了 4 个文件，但没有对应的显式 handoff”*，于是自动从最新 Codex 会话尾部切片 + 当前 Git diff 文件列表，现场拼出一段 `auto_fallback_handoff` 交给反重力。彻底消除“忘了点交接”的焦虑。

---

### 1.2 双层记忆架构：项目记忆 + 全局个人记忆

**现状痛点**：目前所有记忆都绑定在单个项目的 `.agent-sync/` 目录下，无法沉淀“我自己的长期开发习惯”。每开一个新项目，都要重新告诉 Codex 和反重力“我用 Windows + pnpm”、“注释用中文”、“别擅自升级大版本依赖”。

**升级方案**：引入清晰的**双层明文 Markdown 记忆**：

| 层级 | 存储位置 | 作用范围 | 典型内容 | 是否进 Git |
|---|---|---|---|---|
| **项目记忆（Project Memory）** | `<项目根>/.agent-sync/` | 当前代码仓库 | 项目架构、开发进度、ADR 决策、踩坑记录、交接单 | 建议进 Git（或团队共享） |
| **全局个人记忆（User Memory）** | `%APPDATA%/Cross-Agent Sync/user-memory/`（或 `~/.cross-agent-sync/user-memory/`） | 本机所有项目、所有 Agent | 代码风格、常用技术栈、本机环境坑（代理/路径/Shell）、沟通偏好 | 仅本机私有 |

新增 2 个轻量 MCP 工具：`get_user_preferences`、`update_user_preference`（带确认与审计），并在 `get_work_briefing` 中默认附带精简版个人偏好。

---

### 1.3 防“记忆污染”：决策生命周期 + 踩坑库（Pitfalls）

**现状痛点**：`decisions` 表目前只记录新增，没有失效机制。当第 1 周决定“用方案 A”，第 3 周推翻改为“用方案 B”时，两条记录都会被搜出来，容易误导新接手的 Agent。

**升级方案**：吸收 Graphiti 的时序有效性与 MCP Memory Service 的冲突隔离思想，但用**零 LLM 成本、纯结构化 + 明文 Markdown** 落地：

1. **ADR 生命周期状态**：
   - 给 `decisions` 增加 `status`（`active` | `superseded` | `deprecated`）、`superseded_by`（指向新决策 ID）、`tags` 字段。
   - 在 `record_decision` 工具中增加可选参数 `supersedes_decision_id`：当新决策推翻旧决策时，自动把旧决策的 SQLite 状态和对应 `.md` 文件头部标记为 `Status: superseded (by <new-id>)`。
   - 默认检索和 `get_work_briefing` **只返回 `active` 决策**，除非 Agent 显式查历史演进（`include_superseded: true`）。
2. **独立“已踩过的坑”分区（`pitfalls.md` / `lessons`）**：
   - 实战中跨 Agent 最容易重复踩同一个坑（比如某个库的 Windows 打包坑、某接口的隐藏鉴权逻辑）。
   - 把“踩坑与解法”作为一等公民结构化沉淀（`symptom` 现象 + `root_cause` 根因 + `fix` 解法 + `related_files` 关联文件），并自动进入混合检索。
3. **记忆保鲜度提示（Freshness）**：
   - 当某个上下文文档超过 N 天未更新、且其间项目已有大量 Git 提交时，桌面端和简报里自动给一个温和提示（`stale: true`），避免过期文档冒充最新真相。

---

### 1.4 增强型结构化交接（Rich Handoff）

**现状痛点**：当前 `handoffs` 只有 `summary`、`completed_tasks`、`next_steps` 三个纯文本字段，缺少代码现场锚点。

**升级方案**：调用 `create_handoff` 时，**由服务端自动补全客观现场信息**（不需要 Agent 手动填，减少幻觉）：

- **自动采集字段**（Core 自动读取 Git / Conversation 填充）：
  - `git_branch`、`git_head_sha`、`dirty_files`（当前未提交改动文件列表）
  - `source_conversation_id`（自动关联最近一条同项目同 Agent 的会话 ID）
- **可选增强字段**（Agent 按需填写）：
  - `open_questions`（尚未拍板、需要下个 Agent 或用户确认的问题）
  - `verification_status`（最近一次构建/测试状态，如 `pnpm test: passed`）
  - `focus_files`（下个 Agent 接手时最先该看的 3~5 个核心文件路径）

---

### 1.5 本地混合检索引擎：FTS5 + 可选本地 ONNX 向量（零 API 成本）

**现状痛点**：目前 `search_context` 和 `search_conversations` 仅靠关键词与 SQLite FTS5 trigram，字面匹配极快，但缺少语义泛化能力（搜“启动报错”捞不到写着“端口冲突导致进程退出”的记录）。

**升级方案**：采用 **FTS5 + 本地轻量向量双路召回 + RRF（倒数排名融合）**：

1. **默认层（始终开启，零依赖）**：保留现有 SQLite FTS5 trigram，保证启动快、安装包体积可控、精确词/函数名/报错码 100% 命中。
2. **增强层（可选一键开启，纯本地免费）**：
   - 使用 `onnxruntime-node`（或 `@huggingface/transformers`）在本地跑一个极轻量的中英双语小模型（如 `bge-small-zh-v1.5` 或 `paraphrase-multilingual-MiniLM-L12-v2` 量化版，约 30~90MB，首次开启时按需下载到 `userData/models/`，不拖大主安装包）。
   - 仅对**高价值语料**做向量化：项目上下文分块、ADR 决策、Handoff 摘要、踩坑记录、以及清洗后的用户提问与助手结论段落（不对冗长的工具调用日志做向量化）。
   - 向量存储在本地 SQLite 增量表（纯 JS 余弦相似度在个人几千~几万条切片规模下耗时仅几毫秒，无需引入额外原生二进制，保持现有零原生模块架构优势）。
   - 检索时将 FTS5 排名与向量相似度排名用 **RRF 算法** 融合，并附带时间衰减加权（越新的有效记录权重越高）。

---

### 1.6 规则注入与外部代码图谱协同

1. **智能 `AGENTS.md` / `CLAUDE.md` 接力协议模板**：
   - 适配器写入项目规则文件时，默认附带一段极简、高执行率的协作协议（约 10 行）：
     - *开始新任务或刚切换工具时，先调一次 `get_work_briefing` 同步现状；*
     - *遇到重大架构选型或推翻旧方案时，调 `record_decision`；*
     - *阶段性完成或准备换工具前，调 `create_handoff` 留交接单。*
   - 让 Agent 自己养成“上岗看简报、下班写交接”的习惯，用户不用每次在聊天框里手动提醒。
2. **与 Codebase Memory MCP 的零冲突协同**：
   - Cross-Agent Sync 坚持不重复造“AST 代码解析器”，而是定位为**语义与流程中枢**；
   - 在桌面端「工具连接」页面可增加“推荐搭档状态检测”（如检测到用户也装了 `Codebase Memory MCP`，自动在生成的 `AGENTS.md` 里补充一句分工指引：*“查代码调用链用 Codebase Memory，查历史决策/进度/对话用 Cross-Agent Sync”*）。

---

## 二、零学习成本的软件操作逻辑设计

要做到“**基本没有学习成本**”，核心原则不是把说明书写得更详细，而是**消灭概念、隐藏配置、把 90% 的工作自动化，只把最直观的一个动作摆在用户眼前**。

### 2.1 三层渐进式交互模型（越高频，步骤越少）

```text
Level 0（80% 日常场景）：完全不用打开软件
  └─ 后台静默同步 + AGENTS.md 自动协议
  └─ 在 Codex 写完 → 打开反重力直接说“接着刚才的做” → 自动调 get_work_briefing 续上

Level 1（15% 显式接力场景）：3 秒托盘 / 快捷键接力
  └─ 点系统托盘图标（或按全局快捷键 Ctrl+Shift+H）
  └─ 弹出迷你接力浮窗：显示“最近活跃项目 + 上次工具” → 点【复制给下一个 Agent】→ 粘贴即续聊

Level 2（5% 查看与整理场景）：打开桌面端“项目驾驶舱”
  └─ 看时间线、改一两行项目笔记、删掉过时决定、加新项目或一键接入新工具
```

---

### 2.2 30 秒零门槛首次启动（Onboarding 重构）

取消复杂的表单和术语说明，首次安装打开软件只做 **2 步确认**：

1. **第 1 步：自动连上你的 AI 工具**
   - 启动瞬间自动扫描本机已安装的 Codex、反重力、Claude Code、ZCode、DeepSeek Harness。
   - 只给一个醒目的主按钮：**「一键全部接通」**（后台自动备份原配置 → 写入全局 MCP → 做连通性自检 → 逐个亮起绿灯）。
   - 隐藏 `mcp_config.json` 路径、STDIO 参数等技术细节（折叠到“查看配置详情”里）。
2. **第 2 步：选出你正在做的项目（自动推荐）**
   - 不让用户对着空输入框发呆，而是**自动读取 Codex / 反重力最近 7 天打开过的本地项目路径**，列成勾选清单（例如：`☑ cross-agent-sync`、`☑ my-app`）。
   - 用户直接勾选 → 点「开始同步」（也支持拖入任意文件夹），后台自动初始化 `.agent-sync/` 并同步最近会话。
3. **完成页（1 句话教会全部用法）**：
   - 只展示一句话卡片：*“已经连好了！以后在 Codex 或反重力里，直接说 **‘同步一下最新进度，接着做’** 即可。”*

---

### 2.3 桌面端信息架构重构：3 个一级入口 + 顶部项目锚点

对比 `v0.4.1` 的布局问题（项目切换器在左下角、默认进全部会话流、项目记忆里嵌套 4 个子 Tab），建议重构为**以“当前项目”为绝对中心**的极简结构：

```text
┌──────────────────────────────────────────────────────────────────────┐
│ [项目切换器 ▼ cross-agent-sync]  [＋]    ● 5 个工具已连通   [⚡ 一键接力] │  ← 顶部常驻栏
├──────────────┬───────────────────────────────────────────────────────┤
│ 🧭 接力台     │  【当前现场卡片】                                      │
│ 🧠 项目大脑   │  上次活跃：Codex · 8 分钟前 · 分支 feat/auth · 改了 3 文件 │
│ 🔌 工具连接   │  最新进展：已完成登录校验，下一步写单测                  │
│              │  [📋 复制给反重力]  [📋 复制给 Claude Code]  [🔄 刷新]   │
│              │                                                       │
│              │  【项目时间线】（按时间混合展示：对话 / 交接 / 代码变动）   │
│              │  • 10:24 [Codex 对话] 修复了 token 刷新竞态 → [从这里续聊]│
│              │  • 10:20 [交接单] Codex → 未指定 · 完成 2 项任务         │
│              │  • 09:50 [反重力 对话] 讨论认证模块目录拆分 → [从这里续聊] │
│ ⚙ 设置       │                                                       │
└──────────────┴───────────────────────────────────────────────────────┘
```

#### 三个一级页面的职责（消灭子菜单迷宫）

1. **🧭 接力台（默认首页）**
   - **顶部「当前现场卡片」**：一眼回答三个问题——*上次用什么工具？干到哪了？现在改了哪些文件？*
   - **右侧/卡片内主操作「一键接力」**：点击直接复制一段**极简接力提示词**（包含当前项目路径、最新进展摘要、以及指引目标 Agent 调用 `get_work_briefing` / `get_conversation` 的指令），甚至支持按目标 Agent 定制（如“复制给反重力”、“复制给 Codex”）。
   - **下方「统一项目时间线」**：把现在的“会话列表 + 交接记录 + 文件变动”合并成一条清晰的时间流，支持顶部一键按 Agent 徽章过滤（`全部` / `Codex` / `反重力` / `Claude Code`）。每条对话卡片右上角直接放一个 **「从这里续聊」** 按钮，点一下就复制续聊包。
   - *注：保留一个切换开关「查看全部项目历史」，满足未建项目时浏览全局会话的需求。*

2. **🧠 项目大脑（卡片化管理记忆，所见即所得）**
   - 不再把用户丢进 4 个冷冰冰的 Tab 和原始文件名里，而是分成 4 个直觉分区：
     - **AI 必读摘要**：项目的“一页纸简介与当前状态”，支持像 Notion/Typora 一样直接点击编辑，实时回写 `.agent-sync/`。
     - **待办与进度**：轻量看板/清单（进行中 / 待处理 / 已完成），可直接勾选或拖给下一个 Agent。
     - **已拍板的决定 & 踩坑记录**：每条带绿色「生效中」或灰色「已废止」标签；用户点一下就能把过时决策标为“已废止”，彻底防止 AI 被旧方案带偏。
     - **我的全局习惯**：编辑跨项目通用的个人偏好（如语言、环境、编码风格）。

3. **🔌 工具连接（灯亮即用）**
   - 一排直观的 Agent 卡片（Codex、反重力、Claude Code、ZCode、DeepSeek Harness），每张卡片只有**状态绿灯 + 开关/一键修复按钮**。
   - 自动检测配置是否被工具更新覆盖，异常时顶部给一句人话提示（如 *“反重力配置似乎被重置了，点此一键修复”*），不甩报错堆栈。

---

### 2.4 实战场景剧本：从 Codex 切到反重力

| 场景 | 用户实际操作 | 后台自动发生的事 | 学习成本 |
|---|---|---|---|
| **场景 A：正常接力（最常见）** | 1. 在 Codex 聊完，直接关闭或最小化<br>2. 打开反重力，打一句：**“同步一下当前进度，接着把单测补完”** | 反重力根据 `AGENTS.md` 自动调 `get_work_briefing` → 拿到最新进展/Git改动/任务/最近对话 → 直接开写 | **0 操作**（甚至不用打开本软件） |
| **场景 B：跨话题精准续聊** | 1. 想让反重力接着昨天 Codex 的某一次讨论继续<br>2. 点托盘或打开「接力台」→ 找到那条 Codex 对话 → 点 **「从这里续聊」**<br>3. 去反重力 `Ctrl+V` 回车 | 自动生成带 `conversation_id` 与核心摘要的轻量续聊包 → 反重力按需拉取原对话细节并继续 | **2 次点击** |
| **场景 C：推翻旧方案防 AI 犯傻** | 1. 在「项目大脑 → 已拍板的决定」里找到旧方案<br>2. 点一下 **「标为已废止」**（或在聊天里直接让 AI 记录新决定） | SQLite + `.md` 同步更新为 `superseded`，此后所有 Agent 简报自动屏蔽旧方案 | **1 次点击** |

---

### 2.5 去技术术语化文案对照（降低认知负担）

| 旧文案（偏开发/底层概念） | 建议新文案（直觉化用户语言） |
|---|---|
| 上下文文档（`.agent-sync/context/*.md`） | 项目大脑 / AI 必读摘要 |
| ADR 技术决策 | 已拍板的决定 |
| Handoff 交接记录 | 接力记录 / 交接单 |
| 同步全部会话 / 增量导入 | 刷新最新对话 |
| 测试 MCP 连通（STDIO 握手） | 检查连接状态（绿灯：已连通） |
| 续聊上下文包 | 接力包（按钮文案：**一键接力 / 从这里续聊**） |
| FTS5 索引 / 向量索引 | 智能搜索（开启语义增强） |

---

## 三、底层数据结构与 MCP API 增量变更建议

### 3.1 数据库迁移草案（`0005_context_upgrade.sql`）

保持现有 12 张主表和 FTS5 兼容，仅做增量扩展：

```sql
-- 1. 决策生命周期（防记忆污染）
ALTER TABLE decisions ADD COLUMN status TEXT NOT NULL DEFAULT 'active'; -- active | superseded | deprecated
ALTER TABLE decisions ADD COLUMN superseded_by TEXT REFERENCES decisions(id);
ALTER TABLE decisions ADD COLUMN tags_json TEXT;

-- 2. 增强型交接现场锚点
ALTER TABLE handoffs ADD COLUMN git_branch TEXT;
ALTER TABLE handoffs ADD COLUMN git_head_sha TEXT;
ALTER TABLE handoffs ADD COLUMN dirty_files_json TEXT;
ALTER TABLE handoffs ADD COLUMN open_questions_json TEXT;
ALTER TABLE handoffs ADD COLUMN verification_status TEXT;
ALTER TABLE handoffs ADD COLUMN source_conversation_id TEXT;

-- 3. 全局个人记忆（跨项目）
CREATE TABLE IF NOT EXISTS user_memories (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,      -- style | environment | workflow | constraint
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  relative_path TEXT NOT NULL, -- 对应 user-memory/*.md
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL
);

-- 4. 可选本地向量索引（按需启用，纯 SQLite 存储）
CREATE TABLE IF NOT EXISTS memory_embeddings (
  id TEXT PRIMARY KEY,
  project_id TEXT,             -- NULL 表示全局个人记忆
  source_type TEXT NOT NULL,   -- context | decision | handoff | pitfall | message_chunk
  source_id TEXT NOT NULL,
  chunk_text TEXT NOT NULL,
  embedding BLOB NOT NULL,     -- Float32Array 二进制存储
  model_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_embeddings_scope ON memory_embeddings(project_id, source_type);
```

### 3.2 MCP 工具演进清单（向后兼容）

现有 14 个工具保持名称和参数兼容，新增 4 个核心高价值工具：

| 新增/升级工具 | 类型 | 作用 |
|---|---|---|
| `get_work_briefing`（新增） | 读 | **首选入口**：一次拉取项目摘要、最新交接（含自动兜底快照）、实时 Git 状态、活跃任务、生效决策、个人偏好与最近会话列表 |
| `get_user_preferences`（新增） | 读 | 读取全局跨项目个人习惯与环境约束 |
| `update_user_preference`（新增） | 写 | 新增或更新一条全局个人偏好（同步写本地 `.md` 与审计日志） |
| `record_pitfall`（新增） | 写 | 结构化沉淀踩坑现象、根因与解法，供后续所有 Agent 避坑 |
| `record_decision`（增强） | 写 | 新增可选参数 `supersedes_decision_id`、`tags`，支持自动废止旧决策 |
| `create_handoff`（增强） | 写 | 服务端自动附加 Git 分支/改动文件/关联会话，新增 `open_questions`、`verification_status` |
| `search_context` / `search_conversations`（增强） | 读 | 底层无缝升级为 `FTS5 + 可选本地向量 RRF 融合检索`，工具入参保持不变 |

---

## 四、分阶段落地路线图

建议按“**先让接力丝滑，再让记忆抗污染，最后上语义搜索**”的顺序分 3 个小版本推进，每个版本都能独立带来肉眼可见的体感提升：

### Phase 1（v0.5.0）：接力体验质变（投入最小、感知最强）
- [ ] **MCP 侧**：实现 `get_work_briefing`（含无显式交接时的**自动兜底快照**）与 `create_handoff` 自动采集 Git 现场。
- [ ] **Adapter 侧**：升级自动写入的 `AGENTS.md` / `CLAUDE.md` 接力协议模板，让 Codex 与反重力养成“先看简报、再干活”的习惯。
- [ ] **桌面端侧**：重构导航为「接力台 / 项目大脑 / 工具连接」，项目切换器移至顶部，增加**系统托盘 + 全局快捷键迷你接力浮窗**。

### Phase 2（v0.6.0）：记忆抗污染与零门槛冷启动
- [ ] **数据与 MCP 侧**：落地 `decisions` 生命周期（`active` / `superseded`）、`record_pitfall` 踩坑库、以及跨项目的全局个人记忆（`user-memory/`）。
- [ ] **桌面端侧**：上线 2 步极简冷启动（自动扫描 Agent 一键接通 + 自动从最近会话推荐本地项目目录）；「项目大脑」支持一键标废旧决策与可视化编辑全局习惯。

### Phase 3（v0.7.0）：本地语义检索与生态协同
- [ ] **检索侧**：引入可选的本地轻量 ONNX 嵌入模型（按需下载、零 API 费用），实现 `FTS5 + Vector RRF` 混合检索与时间衰减排序。
- [ ] **生态侧**：在「工具连接」中支持检测并协同 `Codebase Memory MCP`（自动生成分工规则），形成“代码图谱 + 跨 Agent 记忆交接”的完整本地工作台。
