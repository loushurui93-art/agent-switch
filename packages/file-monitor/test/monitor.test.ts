import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

class FakeWatcher extends EventEmitter {
  close = vi.fn(async () => {})
}

let lastWatcher: FakeWatcher | null = null

vi.mock('chokidar', () => ({
  default: {
    watch: () => {
      lastWatcher = new FakeWatcher()
      return lastWatcher
    }
  }
}))

import { createMonitor } from '../src'

afterEach(() => {
  lastWatcher = null
  vi.useRealTimers()
})

describe('createMonitor', () => {
  it('absorbs watcher error events and forwards them to onError safely', async () => {
    const onError = vi.fn(() => {
      throw new Error('callback failure')
    })
    const mon = createMonitor({
      root: 'C:/repo',
      onEvents: () => {},
      onError
    })
    const err = new Error('EPERM')
    expect(() => lastWatcher!.emit('error', err)).not.toThrow()
    expect(onError).toHaveBeenCalledWith(err)
    await mon.stop()
  })

  it('does not throw unhandled when watcher emits error without onError', async () => {
    const mon = createMonitor({
      root: 'C:/repo',
      onEvents: () => {}
    })
    expect(() => lastWatcher!.emit('error', new Error('ENOENT'))).not.toThrow()
    await mon.stop()
  })

  it('stop() is idempotent and clears pending debounced events', async () => {
    vi.useFakeTimers()
    const onEvents = vi.fn()
    const mon = createMonitor({
      root: 'C:/repo',
      debounceMs: 200,
      onEvents
    })
    lastWatcher!.emit('change', 'C:/repo/src/a.ts')
    await Promise.all([mon.stop(), mon.stop()])
    expect(lastWatcher!.close).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    expect(onEvents).not.toHaveBeenCalled()
  })
})
