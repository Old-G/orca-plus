import { describe, expect, it } from 'vitest'
import type { HqMail } from '../../shared/hq-mail-events'
import {
  hqClickUpMailQuery,
  watchHqClickUpMail,
  type HqClickUpMailWatchDeps
} from './hq-clickup-mail-watch'

const NOW = 10_000_000_000

const mails: Record<string, HqMail> = {
  k1: {
    id: 'k1',
    from: 'notifications@tasks.clickup.com',
    subject: 'Review Auto-Hold Logic',
    body: 'Ann Lee mentioned you\nhttps://app.clickup.com/t/task1?comment=101&utm_field=comment',
    receivedAt: NOW - 120_000
  },
  g1: {
    id: 'g1',
    from: 'gitlab@mg.gitlab.com',
    subject: 'Re: Hub (!215)',
    body: 'Merge request !215 was merged\nMerge request URL: https://gitlab.com/acme/hub/-/merge_requests/215',
    receivedAt: NOW - 60_000
  }
}

function deps(noted: [string, number][], queries: string[] = []): HqClickUpMailWatchDeps {
  return {
    // Why newest first: Gmail lists that way, and the pass reads oldest first.
    listMailIds: async (query) => {
      queries.push(query)
      return ['g1', 'k1']
    },
    getMail: async (id) => mails[id] ?? null,
    note: (ref, at) => noted.push([ref, at]),
    now: () => NOW
  }
}

// Owner 10.12: in the mechanical feed a tag on someone else's task reached the reader only through
// the mail intake, which that feed stops — so it never became a card.
describe('ClickUp mail watch (mechanical feed)', () => {
  it('names each mailed task to the ClickUp reader with the mail’s time, GitLab mail aside', async () => {
    const noted: [string, number][] = []
    const queries: string[] = []
    const next = await watchHqClickUpMail(deps(noted, queries), {
      lastCheckAt: null,
      seen: []
    })
    expect(noted).toEqual([['task1', NOW - 120_000]])
    expect(queries[0]).toContain(`after:${Math.floor((NOW - 24 * 60 * 60_000) / 1000)}`)
    expect(next).toEqual({ lastCheckAt: NOW, seen: ['k1', 'g1'] })
  })

  it('reads a mail once, and goes back half an hour from the last look', async () => {
    const noted: [string, number][] = []
    const queries: string[] = []
    await watchHqClickUpMail(deps(noted, queries), {
      lastCheckAt: NOW - 60_000,
      seen: ['k1']
    })
    expect(noted).toEqual([])
    expect(queries[0]).toContain(`after:${Math.floor((NOW - 60_000 - 30 * 60_000) / 1000)}`)
  })

  // Codex P1 (PR #185): ClickUp also mails from per-task addresses; a fixed sender list never found them.
  it('asks Gmail for every clickup.com sender, per-task addresses included', () => {
    const query = hqClickUpMailQuery(NOW)
    expect(query).toContain('from:clickup.com')
    expect(query).not.toContain('gitlab')
  })
})
