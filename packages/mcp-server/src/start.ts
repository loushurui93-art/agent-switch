/**
 * STDIO entry point. Spawned by each agent's MCP config, e.g.:
 *
 *   command: node
 *   args: [<repo>/packages/mcp-server/dist/start.js]
 *   env:   AGENT_SWITCH_DB_PATH=<userData>/agent-switch.db
 *          AGENT_SWITCH_AGENT_ID=zcode|codex|claude-code|antigravity|deepseek-harness|kimi-code
 *          AGENT_SWITCH_PROJECT_ID=<optional legacy single-project binding>
 *
 * Legacy `CAS_*` environment variables are still read as fallbacks so
 * pre-1.0 MCP configs continue working until reconnected.
 *
 * When AGENT_SWITCH_PROJECT_ID is omitted, the server runs in global
 * multi-project mode: agents connect once globally and target projects by
 * `project_path` or `project_id`, while also querying cross-agent
 * conversations on demand.
 */

import { dirname, join } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createDatabase } from '@agent-switch/database'
import { buildServer } from './index'

async function main(): Promise<void> {
  const dbPath = process.env.AGENT_SWITCH_DB_PATH || process.env.CAS_DB_PATH
  const projectId =
    (process.env.AGENT_SWITCH_PROJECT_ID || process.env.CAS_PROJECT_ID)?.trim() || undefined
  const agentId =
    (process.env.AGENT_SWITCH_AGENT_ID || process.env.CAS_AGENT_ID)?.trim() || 'unknown'
  if (!dbPath) {
    console.error('agent-switch-mcp: AGENT_SWITCH_DB_PATH is required')
    process.exit(2)
  }
  const db = createDatabase(dbPath)
  const server = buildServer({
    db,
    projectId,
    agentId,
    liveSync: {
      scanCachePath: join(dirname(dbPath), 'codex-scan-cache.json'),
      zcodeHome: process.env.AGENT_SWITCH_ZCODE_HOME || process.env.CAS_ZCODE_HOME || undefined,
      codexHome: process.env.AGENT_SWITCH_CODEX_HOME || process.env.CAS_CODEX_HOME || undefined,
      claudeHome: process.env.AGENT_SWITCH_CLAUDE_HOME || process.env.CAS_CLAUDE_HOME || undefined,
      antigravityHome:
        process.env.AGENT_SWITCH_ANTIGRAVITY_HOME || process.env.CAS_ANTIGRAVITY_HOME || undefined,
      deepseekHarnessHome:
        process.env.AGENT_SWITCH_DSH_HOME || process.env.CAS_DSH_HOME || undefined,
      kimiCodeHome:
        process.env.AGENT_SWITCH_KIMI_CODE_HOME || process.env.KIMI_CODE_HOME || undefined
    }
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)

  let shuttingDown = false
  const shutdown = (reason: string, exitCode = 0): void => {
    if (shuttingDown) return
    shuttingDown = true
    process.removeListener('SIGINT', onSigint)
    process.removeListener('SIGTERM', onSigterm)
    process.stdin.removeListener('end', onStdinEnd)
    process.stdin.removeListener('close', onStdinClose)

    // Safety timer so shutdown never hangs indefinitely if a transport close stalls
    const forceTimer = setTimeout(() => {
      try {
        db.close()
      } catch {
        /* ignore */
      }
      process.exit(exitCode)
    }, 1500)
    forceTimer.unref()

    Promise.resolve()
      .then(() => server.close())
      .catch((e) => {
        console.error(`agent-switch-mcp: close error on ${reason}:`, e)
      })
      .finally(() => {
        clearTimeout(forceTimer)
        try {
          db.close()
        } catch {
          /* ignore */
        }
        process.exit(exitCode)
      })
  }

  const onSigint = (): void => shutdown('SIGINT', 0)
  const onSigterm = (): void => shutdown('SIGTERM', 0)
  const onStdinEnd = (): void => shutdown('stdin-end', 0)
  const onStdinClose = (): void => shutdown('stdin-close', 0)

  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  process.stdin.on('end', onStdinEnd)
  process.stdin.on('close', onStdinClose)
}

main().catch((e) => {
  console.error('agent-switch-mcp failed:', e)
  process.exit(1)
})
