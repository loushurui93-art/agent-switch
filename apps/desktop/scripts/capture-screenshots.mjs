/**
 * Capture 10 clean, realistic v1.0.0 screenshots for the GitHub README.
 *
 * Run from apps/desktop after `electron-vite build`:
 *   node scripts/capture-screenshots.mjs
 *
 * Uses an isolated throwaway AGENT_SWITCH_E2E_DIR and fictional demo projects
 * so zero private user data is ever touched or captured.
 */

import { _electron as electron } from 'playwright'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(DESKTOP_DIR, '..', '..')
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages', 'database', 'migrations')
const OUT_DIR = join(REPO_ROOT, 'docs', 'screenshots')
const GLOBAL_PROJECT_ID = '__global__'

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isoAgo(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString()
}

function writeFileEnsure(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function applyMigrations(sqlite) {
  sqlite.exec('PRAGMA journal_mode = WAL')
  sqlite.exec('PRAGMA busy_timeout = 5000')
  sqlite.exec('PRAGMA synchronous = NORMAL')
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'
  )
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    const stmts = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
    sqlite.exec('BEGIN IMMEDIATE')
    try {
      for (const stmt of stmts) sqlite.exec(stmt)
      sqlite
        .prepare('INSERT INTO schema_migrations (tag, applied_at) VALUES (?, ?)')
        .run(file, isoAgo(0))
      sqlite.exec('COMMIT')
    } catch (e) {
      try {
        sqlite.exec('ROLLBACK')
      } catch {
        /* ignore */
      }
      throw e
    }
  }
}

function seedDemoWorkspace() {
  const baseTemp = mkdtempSync(join(tmpdir(), 'as-readme-shot-'))
  const userDataDir = join(baseTemp, 'userData')
  const projectsRoot = join(baseTemp, 'projects')
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(projectsRoot, { recursive: true })

  writeFileEnsure(
    join(userDataDir, 'app-prefs.json'),
    JSON.stringify(
      { theme: 'light', minimizeToTray: true, quickRelayShortcut: 'Alt+Shift+C' },
      null,
      2
    ) + '\n'
  )

  const dbPath = join(userDataDir, 'agent-switch.db')
  const sqlite = new DatabaseSync(dbPath)
  applyMigrations(sqlite)

  const projects = [
    {
      id: 'proj-rec',
      name: '智能推荐系统',
      dir: join(projectsRoot, 'smart-recommend'),
      description: '融合双塔召回与重排打分的个性化推荐引擎',
      updatedMinAgo: 18,
      docs: {
        overview: `# 智能推荐系统

## 项目目标
为内容平台提供毫秒级个性化推荐能力，兼顾冷启动覆盖率与点击转化率。

## 核心功能
- 双塔向量召回与多路候选合并
- 轻量重排模型实时打分
- 在线 A/B 实验与离线评估流水线

## 技术栈
- Python 3.12 · FastAPI · PyTorch
- TypeScript · React 控制台
- Redis · PostgreSQL · Parquet 特征仓
`,
        'development-state': `# 当前做到哪

## 当前阶段
v2.3 召回与重排联调阶段

## 已完成
- [x] 双塔用户/内容特征归一化修复
- [x] 候选去重与多样性打散插件
- [x] 离线 HitRate@20 基准提升 4.2%

## 进行中
- [ ] 重排接口压测（目标 P99 < 35ms）

## 下一步建议
- 补充冷启动新内容兜底召回策略
`,
        architecture: `# 结构说明

- \`services/recall/\`：双塔向量检索与多路召回合并
- \`services/rank/\`：重排打分、特征拼接与超时降级
- \`pipelines/features/\`：离线特征构建与归一化参数持久化
- \`apps/console/\`：效果看板与 A/B 分流控制台
`,
        rules: `# 编写习惯

## 沟通与注释
- 所有说明、日志提示和代码注释统一使用简体中文
- 函数命名保持直观，避免无意义缩写

## 工程规范
- 特征归一化参数必须随模型版本一起落盘，禁止在线重新拟合
- 新增接口必须附带超时兜底和最小可复现单测
- 修改排序权重前，先在离线基准集上对比 HitRate@20 与 NDCG@10

## 禁止事项
- 不要在热路径里做同步数据库查询
- 不要绕过灰度开关直接修改线上默认流量比例
`
      },
      decisions: [
        {
          title: '特征归一化统一在导出阶段固化',
          summary:
            '将均值与方差随 ONNX 权重一起打包，彻底消除训练与线上推理分布不一致导致的召回抖动。',
          agentId: 'antigravity',
          minAgo: 45
        },
        {
          title: '重排服务增加 35ms 熔断降级',
          summary: '超时后自动回退至召回粗排分，保障高峰期首页推荐延迟稳定在 50ms 以内。',
          agentId: 'zcode',
          minAgo: 180
        }
      ],
      tasks: [
        { title: '修复双塔召回特征归一化偏差', status: 'done', priority: 1, minAgo: 120 },
        { title: '重排接口 P99 延迟压测与缓存优化', status: 'in_progress', priority: 1, minAgo: 40 },
        { title: '补全冷启动新内容单元测试', status: 'todo', priority: 2, minAgo: 90 },
        { title: '整理 v2.3 灰度上线检查清单', status: 'todo', priority: 2, minAgo: 200 }
      ]
    },
    {
      id: 'proj-ledger',
      name: '跨端记账助手',
      dir: join(projectsRoot, 'cross-ledger'),
      description: '支持离线优先与多端增量同步的极简记账应用',
      updatedMinAgo: 310,
      docs: {
        overview: '# 跨端记账助手\n\n支持离线秒记、账单 CSV 智能导入和跨设备加密同步。',
        'development-state':
          '# 当前做到哪\n\n- [x] 完成离线队列本地落盘\n- [ ] 优化 CSV 字段映射兼容微信/支付宝账单',
        architecture:
          '# 结构说明\n\n- `core/sync/`：增量同步与冲突合并\n- `importers/`：多平台账单解析器',
        rules:
          '# 编写习惯\n\n- 金额一律使用整数分存储，禁止浮点运算\n- 同步冲突保留双方记录，供用户手动确认'
      },
      decisions: [],
      tasks: [
        { title: '完善微信/支付宝账单字段映射', status: 'in_progress', priority: 1, minAgo: 320 }
      ]
    },
    {
      id: 'proj-kb',
      name: '个人知识库',
      dir: join(projectsRoot, 'personal-kb'),
      description: '基于本地 Markdown 的双向链接与语义检索笔记库',
      updatedMinAgo: 1420,
      docs: {
        overview: '# 个人知识库\n\n纯本地 Markdown 存储，支持秒级全文检索与主题关系图谱。',
        'development-state': '# 当前做到哪\n\n- [x] 双向链接图谱索引重构完成\n- [ ] 接入向量库增量更新',
        architecture: '# 结构说明\n\n- `indexer/`：文件监听与 AST 链接提取\n- `search/`：全文 + 语义混合排序',
        rules: '# 编写习惯\n\n- 不改写用户原始 Markdown frontmatter 字段顺序'
      },
      decisions: [],
      tasks: [{ title: '实现向量索引按文件哈希增量刷新', status: 'todo', priority: 2, minAgo: 1500 }]
    }
  ]

  const insertProject = sqlite.prepare(
    'INSERT INTO projects (id, name, root_path, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const insertContext = sqlite.prepare(
    'INSERT INTO contexts (id, project_id, context_type, title, relative_path, version, content_hash, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)'
  )
  const insertDecision = sqlite.prepare(
    'INSERT INTO decisions (id, project_id, title, summary, relative_path, agent_id, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const insertTask = sqlite.prepare(
    'INSERT INTO tasks (id, project_id, title, description, status, priority, version, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?)'
  )

  const docMeta = [
    ['overview', 'Project Overview', 'context/overview.md'],
    ['development-state', 'Development State', 'context/development-state.md'],
    ['architecture', 'Architecture', 'context/architecture.md'],
    ['rules', 'Development Rules', 'context/rules.md']
  ]

  for (const p of projects) {
    mkdirSync(p.dir, { recursive: true })
    const appDir = join(p.dir, '.agent-switch')
    const ts = isoAgo(p.updatedMinAgo)
    writeFileEnsure(
      join(appDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          projectId: p.id,
          projectName: p.name,
          createdAt: isoAgo(5000),
          updatedAt: ts,
          contextFiles: docMeta.map((d) => d[2])
        },
        null,
        2
      )
    )
    insertProject.run(p.id, p.name, p.dir, p.description, isoAgo(5000), ts)
    for (const [type, title, rel] of docMeta) {
      const body = p.docs[type]
      writeFileEnsure(join(appDir, rel), body)
      insertContext.run(randomUUID(), p.id, type, title, rel, sha256(body), ts)
    }
    writeFileEnsure(join(appDir, 'handoffs', '.gitkeep'), '')
    writeFileEnsure(join(appDir, 'context', 'decisions', '.gitkeep'), '')

    const taskRecords = []
    for (const t of p.tasks) {
      const tid = randomUUID()
      const tts = isoAgo(t.minAgo)
      insertTask.run(tid, p.id, t.title, t.status, t.priority, tts, tts)
      taskRecords.push({ id: tid, title: t.title, status: t.status, priority: t.priority })
    }
    writeFileEnsure(
      join(appDir, 'tasks', 'tasks.json'),
      JSON.stringify({ schemaVersion: 1, tasks: taskRecords }, null, 2)
    )

    for (const d of p.decisions) {
      const dts = isoAgo(d.minAgo)
      const rel = `context/decisions/${dts.slice(0, 10)}-${randomUUID().slice(0, 6)}.md`
      writeFileEnsure(join(appDir, rel), `# ${d.title}\n\n${d.summary}\n`)
      insertDecision.run(randomUUID(), p.id, d.title, d.summary, rel, d.agentId, dts, dts)
    }
  }

  sqlite
    .prepare(
      `INSERT INTO handoffs (
        id, project_id, from_agent_id, to_agent_id, summary,
        completed_tasks_json, next_steps_json, git_branch, git_head_sha,
        dirty_files_json, open_questions_json, verification_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      randomUUID(),
      'proj-rec',
      'antigravity',
      'zcode',
      '已完成双塔召回特征归一化参数固化与本地验证，离线 HitRate@20 提升 4.2%，下一步进入重排接口压测。',
      JSON.stringify(['修复训练/推理特征分布不一致', '导出 ONNX 并附带归一化均值方差']),
      JSON.stringify(['执行重排服务 500 QPS 压测', '补充冷启动新内容兜底单测']),
      'feat/recall-norm-v2.3',
      'a4e91c2',
      JSON.stringify(['services/recall/export.py', 'services/rank/scorer.py']),
      JSON.stringify(['冷启动窗口期是否统一设为 24 小时？']),
      '离线单测与基准评估全部通过',
      isoAgo(16)
    )

  const conversations = [
    {
      id: 'conv-1',
      projectId: 'proj-rec',
      agentId: 'antigravity',
      title: '双塔召回模型特征归一化排查',
      cwd: projects[0].dir,
      minAgo: 18,
      messages: [
        {
          role: 'user',
          content:
            '最近线上双塔召回的 HitRate@20 突然比离线低了 4 个点，帮我排查是不是特征归一化哪里不一致。'
        },
        {
          role: 'assistant',
          content:
            '检查后发现线上推理服务在冷启动时对 `user_active_days` 重新做了 batch 归一化，而训练导出时使用的是全局均值和方差。这会导致小流量时段分布严重漂移。'
        },
        {
          role: 'user',
          content: '太好了！帮我把均值和方差直接固化到导出配置里，顺便写一个回归校验脚本。'
        },
        {
          role: 'assistant',
          content:
            '已完成改造：\n1. 在 `services/recall/export.py` 中将 `norm_stats.json` 随模型版本一起打包。\n2. 在线加载时严格校验特征版本与统计摘要，避免错配。\n3. 离线回放验证 HitRate@20 已恢复并提升至 **+4.2%**。'
        },
        {
          role: 'user',
          content: '我待会换 ZCode 接着做重排接口的压测，需要补充什么交接信息？'
        },
        {
          role: 'assistant',
          content:
            '已为你记下进度小结：当前分支 `feat/recall-norm-v2.3`，归一化回归已通过。切换到 ZCode 后直接接着做 500 QPS 压测和 P99 延迟分析即可。'
        }
      ]
    },
    {
      id: 'conv-2',
      projectId: 'proj-rec',
      agentId: 'zcode',
      title: '推荐结果排序重排接口联调',
      cwd: projects[0].dir,
      minAgo: 58,
      messages: [
        {
          role: 'user',
          content: '帮我把多路召回合并后的候选列表接到重排接口上，超时时间设为 35ms。'
        },
        {
          role: 'assistant',
          content:
            '已在 `services/rank/scorer.py` 接入批量打分通道，超过 35ms 自动触发熔断并回退到粗排得分。'
        },
        { role: 'user', content: '多样性打散策略放重排前还是重排后更合适？' },
        {
          role: 'assistant',
          content: '建议放在重排打分之后、返回前端之前，用滑动窗口保证同类目不连续出现超过 2 条。'
        }
      ]
    },
    {
      id: 'conv-3',
      projectId: 'proj-rec',
      agentId: 'codex',
      title: '补全冷启动推荐单元测试与基准',
      cwd: projects[0].dir,
      minAgo: 175,
      messages: [
        { role: 'user', content: '针对刚发布的零交互新内容，补齐一组冷启动召回测试用例。' },
        {
          role: 'assistant',
          content: '已新增 6 个边界用例，覆盖新账号、零历史行为、空标签与热门兜底回退路径。'
        },
        { role: 'user', content: '离线基准里新内容曝光占比怎么样？' },
        {
          role: 'assistant',
          content: '前 24 小时新内容平均曝光占比从 3.1% 提升到 8.6%，点击率保持稳定。'
        }
      ]
    },
    {
      id: 'conv-4',
      projectId: 'proj-ledger',
      agentId: 'claude-code',
      title: '离线同步冲突合并策略设计',
      cwd: projects[1].dir,
      minAgo: 290,
      messages: [
        {
          role: 'user',
          content: '手机断网记了三笔账，电脑同时改了分类，联网后冲突怎么合并最安全？'
        },
        {
          role: 'assistant',
          content: '采用字段级时间戳 + 金额零丢失原则：分类变更自动合并，金额冲突同时保留两条并标记待确认。'
        },
        { role: 'user', content: '这个规则很稳妥，帮我写进项目笔记里。' },
        { role: 'assistant', content: '已记录到「跨端记账助手」的编写习惯与同步规则中。' }
      ]
    },
    {
      id: 'conv-5',
      projectId: 'proj-ledger',
      agentId: 'deepseek-harness',
      title: '账单 CSV 导入字段映射修复',
      cwd: projects[1].dir,
      minAgo: 780,
      messages: [
        {
          role: 'user',
          content: '导入支付宝导出的 CSV 账单时中文表头乱码，而且退款行被算成收入了。'
        },
        {
          role: 'assistant',
          content:
            '已自动识别 GB18030 / UTF-8 BOM 编码，并按「交易类型」与「收/支」组合字段正确归类退款记录。'
        }
      ]
    },
    {
      id: 'conv-6',
      projectId: 'proj-kb',
      agentId: 'zcode',
      title: 'Markdown 双向链接索引性能调优',
      cwd: projects[2].dir,
      minAgo: 1410,
      messages: [
        {
          role: 'user',
          content: '笔记超过 2000 篇之后，启动重建双向链接图谱要 4 秒，能压到 500ms 内吗？'
        },
        {
          role: 'assistant',
          content: '改为基于文件 mtime + 内容哈希的增量索引后，二次启动只需解析变更文件，平均耗时降至 110ms。'
        }
      ]
    },
    {
      id: 'conv-7',
      projectId: 'proj-kb',
      agentId: 'antigravity',
      title: '语义检索向量库增量更新方案',
      cwd: projects[2].dir,
      minAgo: 2100,
      messages: [
        { role: 'user', content: '想把本地语义检索和关键字推荐搜索结合起来，怎么控制内存占用？' },
        {
          role: 'assistant',
          content: '建议按段落分块并采用 int8 量化索引，结合 BM25 + 向量相似度做混合重排，既省内存又准。'
        }
      ]
    },
    {
      id: 'conv-8',
      projectId: GLOBAL_PROJECT_ID,
      agentId: 'codex',
      title: 'Windows PowerShell 编码乱码排查',
      cwd: null,
      minAgo: 3100,
      messages: [
        { role: 'user', content: '在 PowerShell 里输出中文日志偶尔变问号怎么解决？' },
        {
          role: 'assistant',
          content:
            '把 `[Console]::OutputEncoding` 设为 UTF-8，并在脚本头部加上 `chcp 65001` 即可稳定显示中文。'
        }
      ]
    },
    {
      id: 'conv-9',
      projectId: GLOBAL_PROJECT_ID,
      agentId: 'deepseek-harness',
      title: '整理本周技术阅读书单与摘要',
      cwd: null,
      minAgo: 4200,
      messages: [
        { role: 'user', content: '帮我把这周看的三篇推荐系统论文整理成简洁的阅读笔记。' },
        {
          role: 'assistant',
          content: '已按「核心问题、关键改动、可借鉴工程实践」三栏整理完成，方便后续随时检索。'
        }
      ]
    }
  ]

  const insertConv = sqlite.prepare(
    'INSERT INTO conversations (id, project_id, agent_id, external_id, title, source_path, cwd, started_at, updated_at, imported_at, source_hash) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)'
  )
  const insertMsg = sqlite.prepare(
    'INSERT INTO messages (id, conversation_id, external_id, role, content, content_json, sequence, timestamp) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?)'
  )

  for (const c of conversations) {
    const startTs = isoAgo(c.minAgo + 15)
    const updTs = isoAgo(c.minAgo)
    insertConv.run(
      c.id,
      c.projectId,
      c.agentId,
      `ext-${c.id}`,
      c.title,
      c.cwd,
      startTs,
      updTs,
      updTs,
      sha256(c.title)
    )
    c.messages.forEach((m, idx) => {
      insertMsg.run(
        randomUUID(),
        c.id,
        m.role,
        m.content,
        idx + 1,
        isoAgo(c.minAgo + Math.max(0, c.messages.length - idx))
      )
    })
  }

  sqlite.close()
  return { baseTemp, userDataDir }
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  const { baseTemp, userDataDir } = seedDemoWorkspace()
  console.log('[screenshots] seeded demo workspace:', baseTemp)

  let app
  try {
    app = await electron.launch({
      cwd: DESKTOP_DIR,
      args: ['.'],
      env: { ...process.env, AGENT_SWITCH_E2E_DIR: userDataDir, NODE_ENV: 'production' }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('双塔召回模型特征归一化排查').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(800)

    const shot = async (name) => {
      await page.screenshot({ path: join(OUT_DIR, name) })
      console.log('📸', name)
    }

    // 1. Relay home (default 按项目 grouped view)
    await shot('01-relay-home.png')

    // 2. Relay 按时间 view + open top "换个 AI 接着聊" dropdown
    await page.getByRole('button', { name: '按时间', exact: true }).click()
    await page.waitForTimeout(350)
    await page.getByRole('button', { name: '换个 AI 接着聊' }).click()
    await page.waitForTimeout(300)
    await shot('02-relay-time.png')

    // Close menu and restore 按项目 view
    await page.mouse.click(500, 120)
    await page.waitForTimeout(200)
    await page.getByRole('button', { name: '按项目', exact: true }).click()
    await page.waitForTimeout(300)

    // 3. Search ("推荐")
    const searchInput = page.getByPlaceholder('搜项目名、对话标题或聊天内容…')
    await searchInput.fill('推荐')
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    await page.waitForTimeout(600)
    await shot('03-relay-search.png')

    // Clear search
    await page.getByRole('button', { name: '清空搜索' }).click()
    await page.waitForTimeout(450)

    // 4. Conversation drawer open + click copy toast
    await page.getByText('双塔召回模型特征归一化排查').first().click()
    await page.waitForTimeout(550)
    const copyBtn = page.getByRole('button', { name: '复制给别的 AI 接着聊' })
    await copyBtn.waitFor({ state: 'visible', timeout: 8000 })
    await copyBtn.click()
    await page.waitForTimeout(450)
    await shot('04-relay-drawer.png')

    // Close drawer and wait for toast to disappear
    await page.keyboard.press('Escape')
    await page.waitForTimeout(2800)

    // 6. Notebook -> 编写习惯
    await page.locator('aside').getByRole('button', { name: '项目笔记' }).click()
    await page.waitForTimeout(450)
    await page.getByRole('button', { name: '编写习惯', exact: true }).click()
    await page.waitForTimeout(450)
    await shot('06-notebook-rules.png')

    // 7. Notebook -> 待办清单
    await page.getByRole('button', { name: '待办清单', exact: true }).click()
    await page.waitForTimeout(450)
    await shot('07-notebook-tasks.png')

    // 8. Tools page
    await page.locator('aside').getByRole('button', { name: '我的工具' }).click()
    await page.waitForTimeout(650)
    await shot('08-tools-connect.png')

    // 9. Settings page
    await page.locator('aside').getByRole('button', { name: '设置' }).click()
    await page.waitForTimeout(550)
    await shot('09-settings-doctor.png')

    // 10. Dark theme relay page
    await page.locator('aside').getByRole('button', { name: '接力台' }).click()
    await page.waitForTimeout(450)
    await page.getByRole('button', { name: '切换到深色' }).click()
    await page.waitForTimeout(550)
    await shot('10-relay-dark.png')

    // 5. Quick-relay mini popup (#quick-relay, light theme)
    await page.getByRole('button', { name: '切换到浅色' }).click()
    await page.waitForTimeout(300)
    await page.setViewportSize({ width: 440, height: 470 })
    await page.evaluate(() => {
      window.location.hash = '#quick-relay'
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByText('快速换个 AI 接着聊').waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(350)
    await shot('05-quick-relay.png')

    console.log('[screenshots] all 10 README screenshots saved to', OUT_DIR)
  } finally {
    if (app) await app.close()
    try {
      rmSync(baseTemp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('[screenshots] FAILED:', err)
  process.exit(1)
})
