/**
 * Health self-check (doctor): checks database integrity, backups, global
 * shortcut status, installed tools, ACTUAL written config entries, and runs
 * parallel live connectivity tests against the configured command/args.
 *
 * All messages are plain Chinese without technical jargon.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { applyWrite, type InspectedMcpEntry } from '@agent-switch/adapter-common'
import { AGENT_KINDS, type AgentKind } from '@agent-switch/shared'
import * as core from '@agent-switch/core'
import { db } from './services'
import { adapters, connectAllDetectedAgents, expectedMcpFor, mcpConfigFor } from './agents'
import { backupNow, listBackups } from './data'
import { getShortcutStatus } from './index'

export interface DoctorFinding {
  id?: string
  group: string
  name: string
  status: 'ok' | 'warn' | 'fail'
  detail?: string
  fixable?: boolean
  agentId?: string
  fixLabel?: string
}

export type Finding = DoctorFinding

function checkActualToolConnection(
  inspected: InspectedMcpEntry
): Promise<{ tools: number | null; error?: string }> {
  const command = inspected.command
  const args = inspected.args ?? []
  if (!command) {
    return Promise.resolve({ tools: null, error: '连接配置缺少启动程序路径' })
  }
  if (args.length > 0 && !existsSync(args[0])) {
    return Promise.resolve({ tools: null, error: '连接服务文件不存在或已移动' })
  }

  let child: ReturnType<typeof spawn>
  try {
    child = spawn(command, args, {
      env: {
        ...(process.env as Record<string, string>),
        ...(inspected.env ?? {})
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (e) {
    return Promise.resolve({
      tools: null,
      error: e instanceof Error ? e.message : String(e)
    })
  }

  return new Promise((resolve) => {
    let buf = ''
    let stderrTail = ''
    let tools: number | null = null
    let settled = false

    const finish = (error?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      resolve({ tools, error })
    }

    const timer = setTimeout(() => {
      const hint = stderrTail.trim() ? `（${stderrTail.trim().slice(0, 120)}）` : ''
      finish(`8 秒内没有收到响应${hint}`)
    }, 8000)

    child.stdin?.on('error', () => {
      /* ignore broken pipe if child exits early */
    })
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      let idx: number
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line) as { id?: number; result?: { tools?: unknown[] } }
          if (msg.id === 1) {
            try {
              child.stdin?.write(
                JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'
              )
              child.stdin?.write(
                JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n'
              )
            } catch {
              /* ignore write after exit */
            }
          } else if (msg.id === 2 && msg.result?.tools) {
            tools = msg.result.tools.length
            finish()
          }
        } catch {
          /* ignore non-JSON output lines */
        }
      }
    })
    child.stderr?.on('data', (d: Buffer) => {
      // Do not abort early on benign stderr text; keep tail only for exit diagnostics.
      stderrTail = `${stderrTail}${d.toString('utf8')}`.slice(-240)
    })
    child.on('error', (e) => finish(`无法启动服务：${e.message}`))
    child.on('exit', (code, signal) => {
      if (settled) return
      const extra = stderrTail.trim() ? `：${stderrTail.trim().slice(0, 140)}` : ''
      finish(`连接程序意外退出（代码 ${code ?? signal ?? '未知'}）${extra}`)
    })

    try {
      child.stdin?.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'agent-switch-doctor', version: app.getVersion() }
          }
        }) + '\n'
      )
    } catch (e) {
      finish(`发送检测请求失败：${e instanceof Error ? e.message : String(e)}`)
    }
  })
}

export async function runDoctor(): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = []
  const projects = core.listProjects(db())

  // app / data integrity -------------------------------------------------
  const dbFile = join(app.getPath('userData'), 'agent-switch.db')
  const dbExists = existsSync(dbFile)
  let dbHealthy = false
  let dbDetail: string
  if (dbExists) {
    try {
      const check = db().get<{ quick_check?: string }>('PRAGMA quick_check')
      dbHealthy = check?.quick_check === 'ok'
      dbDetail = dbHealthy
        ? `数据库正常 · ${app.getPath('userData')}`
        : '数据库自检发现异常，建议恢复备份'
    } catch {
      dbHealthy = false
      dbDetail = '数据库自检失败，建议重启或恢复备份'
    }
  } else {
    dbDetail = `未找到数据文件：${dbFile}`
  }

  findings.push({
    id: 'app:db',
    group: '应用与数据',
    name: `v${app.getVersion()} · 本地数据健康`,
    status: dbHealthy ? 'ok' : 'fail',
    detail: dbDetail
  })

  const backups = listBackups()
  findings.push({
    id: 'backup',
    group: '应用与数据',
    name: '数据备份',
    status: backups.length > 0 ? 'ok' : 'warn',
    detail:
      backups.length > 0 ? `已有 ${backups.length} 份可用备份` : '还没有备份，点此立即创建一份',
    fixable: backups.length === 0,
    fixLabel: backups.length === 0 ? '立即备份' : undefined
  })

  // global shortcut ------------------------------------------------------
  const sc = getShortcutStatus()
  if (!process.env.AGENT_SWITCH_E2E_DIR) {
    findings.push({
      id: 'app:shortcut',
      group: '应用与数据',
      name: '全局快捷键',
      status: sc.shortcutConflict ? 'warn' : sc.shortcutRegistered ? 'ok' : 'warn',
      detail: sc.shortcutConflict
        ? sc.shortcutConflict
        : sc.shortcutRegistered
          ? '快捷浮窗热键已生效'
          : '未设置全局快捷键'
    })
  }

  // projects -------------------------------------------------------------
  findings.push({
    id: 'projects:list',
    group: '项目',
    name: '已添加项目',
    status: projects.length > 0 ? 'ok' : 'warn',
    detail:
      projects.length === 0
        ? '还没有添加项目——可直接查看全部聊天，或在「项目笔记」中添加文件夹'
        : projects.map((p) => p.name).join('、')
  })

  // agents + actual written config + parallel live tests -----------------
  const first = projects[0]
  const liveTestTasks: Array<{
    kind: AgentKind
    displayName: string
    promise: Promise<{ tools: number | null; error?: string }>
  }> = []

  for (const kind of AGENT_KINDS) {
    const a = adapters[kind]
    const installed = a.detectInstallation()
    findings.push({
      id: `detect:${kind}`,
      group: '工具检测',
      name: `${a.displayName} 安装状态`,
      status: installed ? 'ok' : 'warn',
      detail: installed ? '已在电脑上找到' : '尚未检测到安装'
    })
    if (!installed) continue

    const st = a.mcpConfigStatus(first?.rootPath, first?.id, expectedMcpFor(kind))
    const needsRepair = Boolean(st.needsRepair)
    const cleanDetail = !st.configured
      ? `尚未连接到 ${a.displayName}，点击即可一键连上`
      : needsRepair
        ? `连接路径已过期或需要修复（${st.path}）`
        : `已连接（${st.path}）`

    findings.push({
      id: `agent:${kind}`,
      group: '工具连接',
      name: `${a.displayName} 连接设置`,
      status: st.configured && !needsRepair ? 'ok' : 'warn',
      detail: cleanDetail,
      fixable: !st.configured || needsRepair,
      agentId: kind,
      fixLabel: !st.configured ? '一键连接' : needsRepair ? '一键修复' : undefined
    })

    if (st.configured) {
      const inspected = a.inspectMcpConfig?.() ?? { exists: false, valid: false }
      liveTestTasks.push({
        kind,
        displayName: a.displayName,
        promise: checkActualToolConnection(inspected)
      })
    }
  }

  // Run all real subprocess checks concurrently (worst-case ~8s total)
  const testResults = await Promise.all(
    liveTestTasks.map(async (t) => ({ ...t, result: await t.promise }))
  )
  for (const item of testResults) {
    const ok = item.result.tools !== null
    findings.push({
      id: `live:${item.kind}`,
      group: '连通测试',
      name: `${item.displayName} 实际响应`,
      status: ok ? 'ok' : 'fail',
      detail: ok
        ? `连接正常，可调用 ${item.result.tools} 项功能`
        : `响应异常：${item.result.error ?? '未知原因'}`,
      fixable: !ok,
      agentId: item.kind,
      fixLabel: !ok ? '一键修复' : undefined
    })
  }

  return findings
}

export interface DoctorFixResult {
  fixed: boolean
  message: string
  findings: DoctorFinding[]
}

export async function applyDoctorFix(
  input: {
    checkId?: string
    agentId?: AgentKind
  } = {}
): Promise<DoctorFixResult> {
  let targetAgent: AgentKind | undefined = input.agentId
  if (!targetAgent && input.checkId) {
    const match = input.checkId.match(/^(?:agent|live):(.+)$/)
    if (match && (AGENT_KINDS as readonly string[]).includes(match[1])) {
      targetAgent = match[1] as AgentKind
    }
  }

  let fixed: boolean
  let message: string

  try {
    if (input.checkId === 'backup') {
      backupNow()
      fixed = true
      message = '已创建新的数据备份'
    } else if (targetAgent) {
      const adapter = adapters[targetAgent]
      const plan = adapter.planMcpConfig('', mcpConfigFor(targetAgent))
      const res = applyWrite(plan)
      core.logAudit(db(), {
        actorType: 'user',
        action: 'agent.mcpConfigured',
        targetType: 'file',
        targetId: plan.target,
        details: { agent: targetAgent, scope: 'global', mode: 'doctorFix', backup: res.backupPath }
      })
      fixed = true
      message = `已修复 ${adapter.displayName} 的连接配置`
    } else {
      const results = connectAllDetectedAgents()
      const okCount = results.filter((r) => r.connected).length
      const failCount = results.filter((r) => r.installed && !r.connected).length
      fixed = okCount > 0 && failCount === 0
      message =
        failCount > 0
          ? `已修复 ${okCount} 个工具，仍有 ${failCount} 个未成功`
          : okCount > 0
            ? `已一键修复 ${okCount} 个工具的连接配置`
            : '没有需要修复的已安装工具'
    }
  } catch (e) {
    fixed = false
    message = `修复未成功：${e instanceof Error ? e.message : String(e)}`
  }

  const findings = await runDoctor()
  return { fixed, message, findings }
}
