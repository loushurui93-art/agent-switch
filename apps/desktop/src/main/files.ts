/**
 * File monitoring lifecycle + Git read status.
 *
 * Watchers are (re)started for every managed project through a serialized
 * promise chain + generation counter so concurrent project edits/switches can
 * never leak orphan chokidar watchers. Events carry NO agent attribution
 * (guide §12.2) and land in file_events with actor=system.
 */

import { existsSync } from 'node:fs'
import type { Db } from '@agent-switch/database'
import { createMonitor, type Monitor } from '@agent-switch/file-monitor'
import { repoStatus } from '@agent-switch/git-service'
import * as core from '@agent-switch/core'

const monitors = new Map<string, Monitor>()
let lifecycleChain: Promise<void> = Promise.resolve()
let generation = 0

async function stopActiveMonitors(): Promise<void> {
  const active = [...monitors.values()]
  monitors.clear()
  await Promise.all(
    active.map((m) =>
      m.stop().catch((err) => {
        console.warn('[file-monitor] stop failed:', err)
      })
    )
  )
}

export function restartMonitors(getDb: () => Db): Promise<void> {
  const myGen = ++generation
  const run = async (): Promise<void> => {
    await stopActiveMonitors()
    if (myGen !== generation) return

    let projects: ReturnType<typeof core.listProjects>
    try {
      projects = core.listProjects(getDb())
    } catch (err) {
      console.warn('[file-monitor] cannot list projects:', err)
      return
    }

    for (const p of projects) {
      if (myGen !== generation) {
        await stopActiveMonitors()
        return
      }
      if (!existsSync(p.rootPath)) {
        console.warn(`[file-monitor] root path missing, skipping: ${p.rootPath}`)
        continue
      }
      try {
        const monitor = createMonitor({
          root: p.rootPath,
          onEvents: (events) => {
            for (const e of events) {
              try {
                core.reportFileChange(getDb(), {
                  projectId: p.id,
                  relativePath: e.relativePath,
                  eventType: e.eventType,
                  actor: { type: 'system' }
                })
              } catch (err) {
                console.warn('[file-monitor] record failed:', err)
              }
            }
          },
          onError: (err) => {
            console.warn(`[file-monitor] watcher error on ${p.rootPath}:`, err)
          }
        })
        monitors.set(p.id, monitor)
      } catch (err) {
        console.warn(`[file-monitor] cannot watch ${p.rootPath}:`, err)
      }
    }
  }

  lifecycleChain = lifecycleChain.then(run, run)
  return lifecycleChain
}

export function stopMonitors(): Promise<void> {
  generation++
  lifecycleChain = lifecycleChain.then(stopActiveMonitors, stopActiveMonitors)
  return lifecycleChain
}

export function fileEvents(db: Db, projectId: string): unknown {
  return core.listFileEvents(db, projectId, 100)
}

export async function gitStatus(rootPath: string): Promise<unknown> {
  return repoStatus(rootPath)
}
