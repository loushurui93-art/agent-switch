/**
 * Path safety (guide §15.2): every relative path is resolved, normalized and
 * verified to stay inside the project root. Never rely on a bare string
 * `startsWith`.
 */

import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { appError } from '@agent-switch/shared'

/** Resolve `rel` inside `root` or throw PATH_OUTSIDE_PROJECT. */
export function resolveWithin(root: string, rel: string): string {
  const absRoot = resolve(root)
  const abs = resolve(absRoot, rel)
  const relFromRoot = relative(absRoot, abs)
  // Reject absolute results (e.g. Windows cross-drive) and parent escapes
  // (`..` or `../...`), while allowing sibling-named legitimate files like
  // `..notes` and avoiding sibling-dir prefix bypasses (`/foo/bar-evil`).
  if (
    isAbsolute(relFromRoot) ||
    relFromRoot === '..' ||
    relFromRoot.startsWith(`..${sep}`)
  ) {
    throw appError(
      'PATH_OUTSIDE_PROJECT',
      `path escapes project root: ${rel}`
    )
  }
  return abs
}

/** True when `rel` (after normalization) still points inside `root`. */
export function isWithin(root: string, rel: string): boolean {
  try {
    resolveWithin(root, rel)
    return true
  } catch {
    return false
  }
}

export function parentDir(p: string): string {
  return dirname(p)
}

export function joinWithin(root: string, ...parts: string[]): string {
  return resolveWithin(root, join(...parts))
}
