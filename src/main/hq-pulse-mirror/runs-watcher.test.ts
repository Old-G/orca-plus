import type { FSWatcher } from 'node:fs'
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { createRunsWatcher } from './runs-watcher'

function fake() {
  const opened: (EventEmitter & { closed: boolean; close: () => void })[] = []
  let present = false
  let failOpen = false
  const check = createRunsWatcher({
    hqPath: () => '/Users/me/HQ',
    onChange: () => {},
    exists: () => present,
    watchDir: () => {
      if (failOpen) {
        throw new Error('EMFILE')
      }
      const w = Object.assign(new EventEmitter(), {
        closed: false,
        close() {
          this.closed = true
        }
      })
      opened.push(w)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only on/close are used.
      return w as unknown as FSWatcher
    }
  })
  return {
    opened,
    check,
    setPresent: (value: boolean) => (present = value),
    setFail: (value: boolean) => (failOpen = value)
  }
}

describe('runs watcher', () => {
  it('retries on the next signal while HQ/runs is missing, then stays put', () => {
    const f = fake()
    f.check()
    f.check()
    expect(f.opened).toHaveLength(0)
    f.setPresent(true)
    f.check()
    f.check()
    expect(f.opened).toHaveLength(1)
  })

  it('retries after watch throws or the watcher errors', () => {
    const f = fake()
    f.setPresent(true)
    f.setFail(true)
    f.check()
    f.setFail(false)
    f.check()
    expect(f.opened).toHaveLength(1)
    f.opened[0]?.emit('error', new Error('gone'))
    expect(f.opened[0]?.closed).toBe(true)
    f.check()
    expect(f.opened).toHaveLength(2)
  })
})
