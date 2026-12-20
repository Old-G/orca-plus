import { afterEach, expect, it } from 'vitest'
import { readHqIntake } from '../../shared/hq-slack-intake'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { bindIncomingHold, incomingKeys } from './hq-incoming-hold'
import { reviewExternalSignal } from './hq-incoming-cards'
import { runHqGitLabMrNotes, type HqGitLabMrNotesDeps } from './hq-gitlab-mr-notes'
import { forwardHqMrNote } from './hq-reply-forward'
import { originKey } from './hq-incoming-origin'

const at = 1800000000000
const link = 'https://gitlab.com/example/sample/-/merge_requests/7'
const iso = (offset: number) => new Date(at + offset).toISOString()
afterEach(() => bindIncomingHold(undefined))

it('keeps an in-flight GitLab note for review if the gate changes at admission', async () => {
  let manual = false
  const sent: string[] = []
  const reviews: string[] = []
  const journal: unknown[] = []
  bindIncomingHold({ active: () => manual, held: () => false })
  await runHqGitLabMrNotes(
    {
      enabled: () => true,
      mechanical: () => true,
      listOpenMrs: async () => [
        {
          project_id: 12,
          iid: 7,
          web_url: link,
          source_branch: 'sample',
          updated_at: iso(1)
        }
      ],
      listNotes: async () => [
        {
          id: 42,
          created_at: iso(0),
          updated_at: iso(0),
          body: 'Change this',
          author: { username: 'reviewer', name: 'Reviewer', id: 5 }
        }
      ],
      owner: async () => 'owner',
      projects: async () => ['sample'],
      bots: async () => [],
      chatOfBranch: async () => 'chat',
      ingest: () => {
        throw new Error('unexpected ledger write')
      },
      review: (_mr, note) => {
        reviews.push(note.id)
      },
      forward: (chat, mr, note, signal) =>
        forwardHqMrNote(
          {
            forwarded: () => false,
            deliver: async (id, _prompt, validate) => {
              validate?.()
              manual = true
              validate?.()
              sent.push(id)
              return true
            },
            chatName: (id) => id,
            journal: (rows) => {
              journal.push(...rows)
            },
            now: () => at + 100
          },
          chat,
          {
            noteId: note.id,
            mrTitle: mr.title,
            mrUrl: mr.url,
            link: signal.link!,
            author: signal.author,
            text: signal.text,
            project: signal.project
          }
        ),
      now: () => at + 100
    },
    { cursor: 0 }
  )
  expect(sent).toEqual([])
  expect(journal).toEqual([])
  expect(reviews).toEqual(['42'])
})

it('advances a pending note and its proof together, only for a newer edit by the same identity', () => {
  const db = new PulseDb(':memory:')
  bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
  const original = {
    sourceAccount: 'account',
    sourceProjectId: 12,
    sourceAuthorId: '5',
    sourceUpdatedAt: iso(0)
  }
  const capture = (text: string, patch: Partial<typeof original> = {}, url = link) =>
    reviewExternalSignal(
      {
        pulseIntake: () => db.intake,
        pulseListWaitingReplyClaims: () => [],
        pulseListInbox: (includeDone, filter) => db.listInbox({ ...filter, includeDone }),
        pulseAddInboxItem: (input) => db.addInboxItem(input),
        pulseSetInboxCard: (id, change) => db.setInboxCard(id, change)
      },
      {
        key: 'gitlab:example/sample!7',
        ts: 'note:42',
        at,
        text,
        link: `${url}#note_42`,
        author: 'Reviewer',
        authorId: 'reviewer',
        fromOwner: false,
        forOwner: true,
        project: 'sample',
        title: 'Test',
        reader: 'gitlab-mr-notes'
      },
      { ...original, ...patch },
      at + 1000
    )
  const proof = () => db.intake.reviews.origin(originKey('gitlab', 'note:42'))
  try {
    capture('First')
    const id = db.listInbox()[0].id
    capture('Edited', { sourceUpdatedAt: iso(1) })
    expect(proof()?.sourceUpdatedAt).toBe(iso(1))
    capture('Edited', { sourceUpdatedAt: iso(2) })
    expect(proof()?.sourceUpdatedAt).toBe(iso(2))
    for (const change of [
      { sourceAccount: 'other' },
      { sourceProjectId: 20 },
      { sourceAuthorId: '99' },
      { sourceUpdatedAt: iso(1) },
      { sourceUpdatedAt: iso(2) },
      { sourceUpdatedAt: 'bad' }
    ]) {
      capture('Invalid', { sourceUpdatedAt: iso(3), ...change })
    }
    capture('Wrong MR', { sourceUpdatedAt: iso(4) }, `${link}9`)
    expect(db.listInbox()).toHaveLength(1)
    const item = db.listInbox()[0]
    expect(item.id).toBe(id)
    expect(readHqIntake(item.refId)?.text).toBe('Edited')
    expect(proof()).toEqual({ ...original, sourceUpdatedAt: iso(2) })
    expect(
      db.intake.reviews.claim({
        item,
        keys: incomingKeys(item),
        operation: 'pending',
        provider: 'gitlab',
        changes: 0
      })
    ).toBe(true)
    capture('Too late', { sourceUpdatedAt: iso(5) })
    expect(proof()?.sourceUpdatedAt).toBe(iso(2))
    expect(db.listInbox()[0]).toEqual(item)
  } finally {
    db.close()
  }
})

it('rereads pending GitLab notes by ID when creation-order pagination has already stopped', async () => {
  bindIncomingHold({ active: () => true, held: () => false })
  const reviewed: string[] = []
  const requested: string[] = []
  const old = iso(-86_400_000)
  const note = (id: number) => ({
    id,
    created_at: old,
    updated_at: iso(0),
    body: 'Updated',
    author: { username: 'reviewer', name: 'Reviewer', id: 5 }
  })
  await runHqGitLabMrNotes(
    {
      enabled: () => true,
      listOpenMrs: async () => [
        {
          project_id: 12,
          iid: 7,
          web_url: link,
          source_branch: 'sample',
          updated_at: iso(1)
        }
      ],
      listNotes: async () => Array.from({ length: 50 }, (_, i) => note(i + 100)),
      pendingNotes: () => ['42', '43', '44', '45', 'bad', '42'],
      readPendingNote: async (_mr, id) => {
        requested.push(id)
        return {
          ...note(id === '43' ? 50 : Number(id)),
          project_id: id === '44' ? 13 : 12,
          noteable_type: 'MergeRequest',
          noteable_iid: id === '45' ? 8 : 7
        }
      },
      owner: async () => 'owner',
      projects: async () => ['sample'],
      bots: async () => [],
      ingest: () => {
        throw new Error('unexpected ledger write')
      },
      review: (_mr, n) => {
        reviewed.push(n.id)
      },
      now: () => at + 100
    },
    { cursor: at }
  )
  expect(requested).toEqual(['42', '43', '44', '45'])
  expect(reviewed).toEqual(['42'])
})

it('retries the pending ID after the MR leaves the creation window without routing a released note', async () => {
  let manual = true
  let now = at + 3_600_000
  let available = false
  const outcomes: string[] = []
  bindIncomingHold({ active: () => manual, held: () => false })
  const deps: HqGitLabMrNotesDeps = {
    enabled: () => true,
    mechanical: () => true,
    listOpenMrs: async () => [{ project_id: 12, iid: 7, web_url: link, updated_at: iso(1) }],
    listNotes: async () => {
      if (available) {
        throw new Error('Unexpected rescan')
      }
      return []
    },
    pendingNotes: () => ['42', '43'],
    readPendingNote: async (_mr, id) => {
      if (!available) {
        throw new Error('Synthetic interruption')
      }
      if (id === '43') {
        manual = false
      }
      return {
        id,
        created_at: id === '43' ? iso(3_590_000) : iso(-100_000),
        updated_at: id === '43' ? iso(3_590_001) : iso(1),
        body: 'Edited',
        author: { username: 'reviewer', name: 'Reviewer', id: 5 },
        project_id: 12,
        noteable_iid: 7,
        noteable_type: 'MergeRequest'
      }
    },
    owner: async () => 'owner',
    projects: async () => [],
    bots: async () => [],
    ingest: () => {
      throw new Error('unexpected ledger write')
    },
    askNoChat: async () => outcomes.push('routed'),
    review: (_mr, note) => {
      outcomes.push(note.id)
    },
    now: () => now
  }
  const first = await runHqGitLabMrNotes(deps, { cursor: at })
  available = true
  now += 120_000
  const second = await runHqGitLabMrNotes({ ...deps, pendingNotes: () => ['42'] }, first)
  expect(outcomes).toEqual(['42'])
  await runHqGitLabMrNotes({ ...deps, pendingNotes: () => ['43'] }, first)
  expect(outcomes).toEqual(['42'])
  manual = true
  await runHqGitLabMrNotes(deps, second)
  expect(outcomes).toEqual(['42'])
})
