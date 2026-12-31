/**
 * Pure project-grouping and latest-time sorting helpers for the Relay view.
 */

import type { ProjectRow } from '@agent-switch/core'
import { GLOBAL_PROJECT_ID } from '@agent-switch/shared'
import type { ConversationRow, SearchHit } from './api'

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

export function conversationMatchesProject(
  c: Pick<ConversationRow, 'projectId' | 'cwd'>,
  project: ProjectRow
): boolean {
  if (c.projectId === project.id) return true
  if (c.cwd && c.cwd.trim()) {
    const norm = normalizeDirKey(c.cwd)
    const normRoot = normalizeDirKey(project.rootPath)
    if (norm && normRoot && (norm === normRoot || norm.startsWith(`${normRoot}/`))) {
      return true
    }
  }
  return false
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

export interface SearchConversationItem {
  conv: ConversationRow
  projectMeta: ConversationProjectMeta | null
  matchKind: 'title' | 'content'
  snippet: string | null
  hitTimestamp: string | null
}

export interface SearchViewResult {
  matchedProjects: ProjectConversationGroup[]
  titleMatches: SearchConversationItem[]
  contentMatches: SearchConversationItem[]
  /** For 按时间 mode: titleMatches first, then contentMatches */
  timeRanked: SearchConversationItem[]
  /** For 按项目 mode: matches not already shown inside matchedProjects (titleMatches first, then contentMatches) */
  otherMatches: SearchConversationItem[]
}

export function buildSearchResults(params: {
  query: string
  filteredRows: ConversationRow[]
  contentHits: SearchHit[]
  agentFilter: string
  projects: ProjectRow[]
  workspaceNames: Record<string, string>
}): SearchViewResult {
  const qLower = params.query.trim().toLowerCase()
  const lookups = buildLookups(params.projects, params.workspaceNames)

  const hitByConvId = new Map<string, SearchHit>()
  for (const h of params.contentHits) {
    if (params.agentFilter !== 'all' && h.agentId !== params.agentFilter) continue
    if (!hitByConvId.has(h.conversationId)) {
      hitByConvId.set(h.conversationId, h)
    }
  }

  const sortedRows = sortConversationsByLatest(params.filteredRows)
  const rowById = new Map<string, ConversationRow>()
  for (const r of sortedRows) rowById.set(r.id, r)

  // Matching project groups (ordered newest-to-oldest)
  const allGroups = groupConversationsByProject(
    sortedRows,
    params.projects,
    params.workspaceNames
  ).groups
  const matchedProjects = qLower
    ? allGroups.filter((g) => g.name.toLowerCase().includes(qLower))
    : []
  const shownInProjects = new Set<string>()
  for (const g of matchedProjects) {
    for (const c of g.conversations) shownInProjects.add(c.id)
  }

  // Title matches first (newest-to-oldest)
  const titleMatches: SearchConversationItem[] = []
  const titleIds = new Set<string>()
  if (qLower) {
    for (const c of sortedRows) {
      if ((c.title || '').toLowerCase().includes(qLower)) {
        const hit = hitByConvId.get(c.id)
        titleMatches.push({
          conv: c,
          projectMeta: resolveWithLookups(c, lookups),
          matchKind: 'title',
          snippet: hit?.snippet ?? null,
          hitTimestamp: hit?.timestamp ?? null
        })
        titleIds.add(c.id)
      }
    }
  }

  // Content matches after (deduped by conversation, newest-to-oldest)
  const contentMatches: SearchConversationItem[] = []
  for (const [convId, h] of hitByConvId) {
    if (titleIds.has(convId)) continue
    const conv: ConversationRow = rowById.get(convId) ?? {
      id: h.conversationId,
      projectId: h.projectId,
      agentId: h.agentId,
      externalId: h.externalId,
      title: h.conversationTitle,
      sourcePath: h.sourcePath,
      cwd: h.cwd,
      startedAt: h.timestamp,
      updatedAt: h.updatedAt || h.timestamp,
      importedAt: h.updatedAt || h.timestamp || '',
      messageCount: 0
    }
    contentMatches.push({
      conv,
      projectMeta: resolveWithLookups(conv, lookups),
      matchKind: 'content',
      snippet: h.snippet,
      hitTimestamp: h.timestamp
    })
  }
  contentMatches.sort((a, b) => convTimestampMs(b.conv) - convTimestampMs(a.conv))

  const timeRanked = [...titleMatches, ...contentMatches]
  const otherMatches = timeRanked.filter((item) => !shownInProjects.has(item.conv.id))

  return {
    matchedProjects,
    titleMatches,
    contentMatches,
    timeRanked,
    otherMatches
  }
}
