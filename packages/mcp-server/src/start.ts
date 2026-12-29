/**
 * STDIO entry point. Spawned by each agent's MCP config, e.g.:
 *
 *   command: node
 *   args: [<repo>/packages/mcp-server/dist/start.js]
 *   env:   AGENT_SWITCH_DB_PATH=<userData>/agent-switch.db
 *          AGENT_SWITCH_AGENT_ID=zcode|codex|claude-code|antigravity|deepseek-harness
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
        process.env.AGENT_SWITCH_DSH_HOME || process.env.CAS_DSH_HOME || undefined
    }
  })
  await server.connect(new StdioServerTransport())
}

main().catch((e) => {
  console.error('agent-switch-mcp failed:', e)
  process.exit(1)
})
