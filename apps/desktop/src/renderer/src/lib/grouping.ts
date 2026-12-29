/**
 * Pure project-grouping and latest-time sorting helpers for the Relay view.
 */

import type { ProjectRow } from '@cross-agent-sync/core'
import { GLOBAL_PROJECT_ID } from '@cross-agent-sync/shared'
import type { ConversationRow } from './api'

export interface ConversationProjectMeta {
  key: string
  name: string
  subtitle: string | null
}

export interface ProjectConversationGroup {
  key: string
  name: string
  subtitle: string | null
  latestMs: number
  conversations: ConversationRow[]
}

export interface GroupedConversations {
  groups: ProjectConversationGroup[]
  ungrouped: ConversationRow[]
}

const UNNAMED_ZCODE_WORKSPACE_RE =
  /(?:^|\/)\.zcode\/workspace\/(?:default|draft-[^/]+|[0-9a-f-]{36})$/i

export function normalizeDirKey(raw: string): string {
  let s = raw.trim().replace(/\\/g, '/')
  if (!s) return ''
  while (s.length > 1 && s.endsWith('/')) {
    if (/^[a-zA-Z]:\/$/.test(s)) break
    s = s.slice(0, -1)
  }
  if (/^[a-zA-Z]:(?:\/|$)/.test(s)) {
    s = s.toLowerCase()
  }
  return s
}

export function folderBaseName(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || trimmed
}

export function convTimestampMs(c: ConversationRow): number {
  return Date.parse(c.updatedAt || c.startedAt || c.importedAt) || 0
}

export function sortConversationsByLatest(rows: ConversationRow[]): ConversationRow[] {
  return [...rows].sort((a, b) => convTimestampMs(b) - convTimestampMs(a))
}

interface LookupTables {
  projectById: Map<string, ProjectRow>
  projectsByRootDesc: Array<{ project: ProjectRow; normRoot: string }>
  wsNameMap: Map<string, string>
}

function buildLookups(
  projects: ProjectRow[],
  workspaceNames: Record<string, string>
): LookupTables {
  const projectById = new Map<string, ProjectRow>()
  const projectsByRootDesc: Array<{ project: ProjectRow; normRoot: string }> = []
  for (const p of projects) {
    projectById.set(p.id, p)
    const normRoot = normalizeDirKey(p.rootPath)
    if (normRoot) projectsByRootDesc.push({ project: p, normRoot })
  }
  projectsByRootDesc.sort((a, b) => b.normRoot.length - a.normRoot.length)

  const wsNameMap = new Map<string, string>()
  for (const [k, v] of Object.entries(workspaceNames)) {
    const nk = normalizeDirKey(k)
    const nv = v.trim()
    if (nk && nv) wsNameMap.set(nk, nv)
  }
  return { projectById, projectsByRootDesc, wsNameMap }
}

function resolveWithLookups(
  c: ConversationRow,
  lookups: LookupTables
): ConversationProjectMeta | null {
  if (c.projectId !== GLOBAL_PROJECT_ID) {
    const managed = lookups.projectById.get(c.projectId)
    if (managed) {
      return { key: `proj:${managed.id}`, name: managed.name, subtitle: managed.rootPath }
    }
  }

  if (c.cwd && c.cwd.trim()) {
    const norm = normalizeDirKey(c.cwd)
    if (norm) {
      for (const { project, normRoot } of lookups.projectsByRootDesc) {
        if (norm === normRoot || norm.startsWith(`${normRoot}/`)) {
          return { key: `proj:${project.id}`, name: project.name, subtitle: project.rootPath }
        }
      }
      const wsName = lookups.wsNameMap.get(norm)
      if (wsName) {
        return { key: `dir:${norm}`, name: wsName, subtitle: c.cwd }
      }
      if (UNNAMED_ZCODE_WORKSPACE_RE.test(norm)) {
        return null
      }
      return { key: `dir:${norm}`, name: folderBaseName(c.cwd) || c.cwd, subtitle: c.cwd }
    }
  }

  return null
}

export function resolveConversationProjectMeta(
  c: ConversationRow,
  projects: ProjectRow[],
  workspaceNames: Record<string, string>
): ConversationProjectMeta | null {
  return resolveWithLookups(c, buildLookups(projects, workspaceNames))
}

export function groupConversationsByProject(
  rows: ConversationRow[],
  projects: ProjectRow[],
  workspaceNames: Record<string, string>
): GroupedConversations {
  const lookups = buildLookups(projects, workspaceNames)
  const sorted = sortConversationsByLatest(rows)
  const groupMap = new Map<string, ProjectConversationGroup>()
  const ungrouped: ConversationRow[] = []

  for (const c of sorted) {
    const meta = resolveWithLookups(c, lookups)
    if (!meta) {
      ungrouped.push(c)
      continue
    }
    const ts = convTimestampMs(c)
    const existing = groupMap.get(meta.key)
    if (existing) {
      existing.conversations.push(c)
      if (ts > existing.latestMs) existing.latestMs = ts
    } else {
      groupMap.set(meta.key, {
        key: meta.key,
        name: meta.name,
        subtitle: meta.subtitle,
        latestMs: ts,
        conversations: [c]
      })
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => b.latestMs - a.latestMs)
  return { groups, ungrouped }
}
