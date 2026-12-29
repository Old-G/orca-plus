import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createClaudeRejectedSignIns,
  createClaudeRejectedSignInsFile
} from './claude-rejected-sign-ins'

function setup() {
  const signedInAt = new Map<string | null, number | null>([
    ['a', 1],
    ['b', 1],
    [null, null]
  ])
  const rejected = createClaudeRejectedSignIns({
    signedInAt: (id) => signedInAt.get(id),
    onChanged: vi.fn()
  })
  return { rejected, signedInAt }
}

describe('claude rejected sign-ins', () => {
  it('keeps an account through a switch and names where the work went', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'a')
    rejected.reject('a', 200, 'a')
    rejected.switchedTo('b')
    rejected.reject('a', 300, 'b')
    rejected.refresh()
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 100, movedTo: 'b' }])
  })

  it('a refusal first seen after the switch names the account selected now', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'b')
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 100, movedTo: 'b' }])
  })

  it('selecting the account back does not repair it', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'a')
    rejected.switchedTo('b')
    rejected.switchedTo('a')
    expect(rejected.list()).toHaveLength(1)
    rejected.reject('a', 300, 'a')
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 300 }])
  })

  it('lets go once the account signed in again, answered, was removed, or the owner says so', () => {
    const { rejected, signedInAt } = setup()
    const rejectAll = (): void => ['a', 'b', null].forEach((id) => rejected.reject(id, 100, id))
    rejectAll()
    signedInAt.set('a', 150)
    signedInAt.delete('b')
    rejected.refresh()
    expect(rejected.list()).toEqual([{ accountId: null, at: 100 }])
    rejected.answered(null, 100 + 60_000)
    expect(rejected.list()).toHaveLength(1)
    rejected.answered(null, 100 + 6 * 60_000)
    expect(rejected.list()).toEqual([])
    rejectAll()
    rejected.clear()
    expect(rejected.list()).toEqual([])
  })

  it('survives a restart of the app', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rejected-sign-ins-'))
    try {
      const file = createClaudeRejectedSignInsFile(join(folder, 'rejected.json'))
      const deps = { signedInAt: () => 1, file, onChanged: vi.fn() }
      createClaudeRejectedSignIns(deps).reject('a', 100, 'a')
      const restarted = createClaudeRejectedSignIns(deps)
      restarted.answered('a', 100 + 60_000)
      restarted.switchedTo(null)
      expect(createClaudeRejectedSignIns(deps).list()).toEqual([
        { accountId: 'a', at: 100, movedTo: null }
      ])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
