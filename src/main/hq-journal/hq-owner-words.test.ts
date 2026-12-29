import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HQ_OWNER_WORDS_SOURCE,
  HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { hqPlusLog, type HqPlusCard } from '../../shared/hq-plus-log'
import type { PermissionTurnState } from '../orca-plus/outgoing-approval/outgoing-permission-delivery'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqJobRow } from './hq-journal-jobs'
import { createHqOwnerWords } from './hq-owner-words'
import { guardSavedNotes, refusalProof, wordsStanding } from './hq-owner-words-attempt'
import type { HqOwnerWordsDeps } from './hq-owner-words-types'

// Custom build (hq-owner-words, T44): his answers to a job's card were written down and nobody read them.

const PLACE = { room: 'acme', project: null, firm: true }
const PHONE = { deviceId: 'phone', pairedAt: 1, seal: 'seal' }
let dir: string
let db: PulseDb
let clock: number
let ids: number
let opened: string[]
let closed: string[]
let tabs: Set<string>
let sent: { chat: string; prompt: string; id: string }[]
let state: (chat: string, id: string) => PermissionTurnState
let decided: string[]

const openDb = (): PulseDb => new PulseDb(join(dir, 'pulse.db'))

function service(change: Partial<HqOwnerWordsDeps> = {}) {
  return createHqOwnerWords({
    pulse: {
      getEntry: (id) => db.getJournalEntry(id),
      list: (query) => db.listJournal(query),
      record: (inputs) => db.recordJournal(inputs)
    },
    successor: (id) => id,
    openTabs: () => tabs,
    canStart: () => true,
    open: async () => {
      const chat = `chat-${opened.length + 1}`
      opened.push(chat)
      tabs.add(chat)
      return chat
    },
    prepare: async () => {},
    deliver: async (chat, prompt, id) => {
      // As the host does: a known id replays, it never sends twice.
      if (!sent.some((turn) => turn.id === id)) {
        sent.push({ chat, prompt, id })
      }
      return 'taken'
    },
    onlyWhile: () => {},
    closeUntouched: async (chat) => closed.push(chat),
    state: async (chat, id) => state(chat, id),
    withdraw: async () => true,
    standing: async () => 'none',
    decide: (draft, outcome) => {
      decided.push(`${draft}:${outcome}`)
      return outcome === 'rejected' ? 'dropped' : 'done'
    },
    undecided: () => true,
    phoneHolds: () => true,
    name: (chat) => chat,
    newOperationId: () => `op-${(ids += 1)}`,
    now: () => (clock += 1),
    wait: async () => {},
    ...change
  })
}

function ask(question = 'Look into it?', options?: string[]): HqJournalEntry {
  const row = hqJobRow(
    { job: 'nightly', found: 'Two runs failed', ask: question, options },
    PLACE,
    (clock += 1)
  )
  db.recordJournal([row])
  const [entry] = db.listJournal({ dedupeKey: row.dedupeKey ?? '' })
  if (!entry) {
    throw new Error('no card')
  }
  return entry
}

function askPermission(): HqJournalEntry {
  db.recordJournal([
    {
      ...ask(),
      at: (clock += 1),
      kind: 'approve.request',
      address: null,
      title: 'Permission: rotate the key',
      body: 'Rotate it?',
      needs: 'owner:approve',
      refKind: 'draft',
      refId: 'draft-1',
      source: 'agent-permission',
      dedupeKey: 'approve.request:draft-1'
    }
  ])
  const [request] = db.listJournal({ dedupeKey: 'approve.request:draft-1' })
  if (!request) {
    throw new Error('no request')
  }
  return request
}

const cardOf = (id: string): HqPlusCard | undefined =>
  hqPlusLog(db.listJournal({ limit: 200 }), [], 0).find(
    (item): item is HqPlusCard => item.kind === 'card' && item.id === id
  )

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hq-owner-words-'))
  db = openDb()
  clock = Date.now()
  ids = 0
  opened = []
  closed = []
  tabs = new Set(['other'])
  sent = []
  state = () => 'accepted'
  decided = []
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('a decision on its way with a note holds the request, across a restart, until it settles', async () => {
  const request = askPermission()
  let taken = (): void => undefined
  const words = service({
    prepare: () =>
      new Promise((resolve) => {
        taken = resolve
      })
  })
  expect(words.deciding('draft-1')).toBe(false)
  const answered = words.answer({ entryId: request.id, text: 'at night', outcome: 'approved' })
  expect(words.deciding('draft-1')).toBe(true)
  expect(service().deciding('draft-1')).toBe(true)
  expect(words.deciding('draft-2')).toBe(false)
  await vi.waitFor(() => expect(opened).toHaveLength(1))
  taken()
  await answered
  expect(decided).toEqual(['draft-1:approved'])
  expect(words.deciding('draft-1')).toBe(false)
})

it.each(['approved', 'rejected'] as const)(
  'a request decided before its card closed takes no %s with a note, and no chat hears of one',
  async (outcome) => {
    const request = askPermission()
    const words = service({ undecided: (draft) => draft !== 'draft-1' })
    await expect(words.answer({ entryId: request.id, text: 'at night', outcome })).rejects.toThrow(
      'already decided'
    )
    expect([opened, sent, decided]).toEqual([[], [], []])
    expect(words.deciding('draft-1')).toBe(false)
  }
)

it("the owner's words on a job card reach one chat", async () => {
  const card = ask()
  const words = service()
  const press = { entryId: card.id, text: 'Find out why and write a report' }
  const [mac, phone] = await Promise.all([words.answer(press), words.answer(press)])
  expect(mac.chat).toEqual({ sessionId: 'chat-1', name: 'chat-1', started: true })
  expect(phone.chat).toEqual(mac.chat)
  await words.answer(press)
  expect(opened).toEqual(['chat-1'])
  expect(sent).toHaveLength(1)
  expect(sent[0]?.prompt).toContain('"""\nFind out why and write a report\n"""')
  expect(sent[0]?.prompt).toContain('> Found: Two runs failed')
  expect(cardOf(card.id)).toMatchObject({ open: false, sessionId: 'chat-1' })

  // The job's next card goes to the same chat; once its tab is closed, to a new one.
  await words.answer({ entryId: ask().id, text: 'Same again' })
  expect(sent.map((turn) => turn.chat)).toEqual(['chat-1', 'chat-1'])
  tabs.delete('chat-1')
  await words.answer({ entryId: ask().id, text: 'And again' })
  expect(sent.at(-1)?.chat).toBe('chat-2')

  // A chat «To chat» opened about the card takes the words before any other.
  tabs.add('about-card')
  await words.answer({ entryId: ask().id, text: 'Go on', chat: 'about-card' })
  expect(sent.at(-1)?.chat).toBe('about-card')
})

it("a job card's own button settles it and opens no chat", async () => {
  const card = ask('Keep it?', ['Seen', 'keep'])
  expect((await service().answer({ entryId: card.id, text: 'keep' })).chat).toBeUndefined()
  expect(opened).toEqual([])
  expect(sent).toEqual([])
  expect(cardOf(card.id)?.open).toBe(false)
})

it.each(['before the chat opened', 'after the chat got them'])(
  'words a restart interrupted %s go out once',
  async (when) => {
    const card = ask()
    const never = new Promise<never>(() => {})
    const interrupted = service(
      when === 'before the chat opened' ? { open: () => never } : { state: () => never }
    )
    void interrupted.answer({ entryId: card.id, text: 'Fix it' })
    await vi.waitFor(() =>
      expect(db.listJournal({ source: HQ_OWNER_WORDS_SOURCE, status: 'open' })).toHaveLength(1)
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
    db.close()
    db = openDb()
    const restarted = service()
    restarted.resume()
    await restarted.answer({ entryId: card.id, text: 'Fix it' })
    service().resume()
    expect(opened).toEqual(['chat-1'])
    expect(sent).toHaveLength(1)
    expect(cardOf(card.id)?.open).toBe(false)
    expect(db.listJournal({ source: HQ_OWNER_WORDS_SOURCE, status: 'open' })).toEqual([])
  }
)

it('a job card stays open when its words reached nobody', async () => {
  const card = ask()
  const press = { entryId: card.id, text: 'Fix it' }
  const noChat = service({
    open: async () => {
      throw new Error('no workspace')
    }
  })
  await expect(noChat.answer(press)).rejects.toThrow('no workspace')
  expect(cardOf(card.id)).toMatchObject({ open: true, undelivered: 'no workspace' })

  // The chat opened but refused: the next press goes to that chat, not to a second one.
  state = () => 'rejected'
  await expect(service().answer(press)).rejects.toThrow('refused')
  expect(cardOf(card.id)?.open).toBe(true)
  // Unconfirmed words may be there already, so they go again only under the same id.
  state = () => 'unknown'
  await expect(service().answer(press)).rejects.toThrow('did not confirm')
  const unconfirmed = sent.at(-1)?.id
  const count = sent.length
  state = (_chat, id) => (id === unconfirmed ? 'accepted' : 'unknown')
  await service().answer(press)
  expect(opened).toEqual(['chat-1'])
  expect(sent).toHaveLength(count)
  expect(cardOf(card.id)?.open).toBe(false)
  expect(cardOf(card.id)?.undelivered).toBeUndefined()
})

it('a note whose phone lost its permission while the chat was opening goes nowhere', async () => {
  const request = askPermission()
  let allowed = true
  const words = service({
    prepare: async () => {
      allowed = false
    },
    phoneHolds: () => allowed
  })
  const press = { entryId: request.id, text: 'at night', outcome: 'approved' as const }
  await expect(words.answer({ ...press, phone: PHONE })).rejects.toThrow('permission')
  expect([sent, decided]).toEqual([[], []])
  expect(cardOf(request.id)?.open).toBe(true)
  expect(words.deciding('draft-1')).toBe(false)
  expect([opened, closed]).toEqual([['chat-1'], ['chat-1']])
})

it.each([
  { why: 'the agent did not start', standing: 'none' as const, holds: true },
  { why: 'nobody knows whether the chat has the note', standing: 'unknown' as const, holds: false }
])('the chat opened for a phone’s note stays when $why', async ({ standing, holds }) => {
  const request = askPermission()
  let allowed = true
  state = () => {
    allowed = holds
    return 'held'
  }
  const words = service({
    phoneHolds: () => allowed,
    withdraw: async () => standing === 'none',
    standing: async () => standing
  })
  const press = { entryId: request.id, text: 'at night', outcome: 'approved' as const }
  await expect(words.answer({ ...press, phone: PHONE })).rejects.toThrow('Not delivered')
  expect([opened, closed]).toEqual([['chat-1'], []])
})

describe('a phone’s note a busy chat keeps in its queue', () => {
  /** The chat's turn ends once `end` is called; the chat then asks the note's condition, as the host does. */
  async function queuedNote(request = askPermission(), outcome?: 'approved') {
    tabs.add('busy')
    let allowed = true
    let ended = false
    let took: boolean | null = null
    const conditions = new Map<string, () => boolean>()
    const queued = vi.fn()
    const words = service({
      phoneHolds: () => allowed,
      onlyWhile: (id, holds) => {
        if (holds) {
          conditions.set(id, holds)
        } else {
          conditions.delete(id)
        }
      },
      state: async (chat, id) => {
        if (chat !== 'busy') {
          return 'accepted'
        }
        await new Promise((resolve) => setTimeout(resolve, 1))
        if (ended && took === null) {
          took = conditions.get(id)?.() ?? true
        }
        return took === null ? 'waiting' : took ? 'accepted' : 'held'
      },
      withdraw: async () => took !== true,
      standing: async () => (took ? 'accepted' : 'none')
    })
    const press = { entryId: request.id, text: 'at night', outcome, chat: 'busy', phone: PHONE }
    const done = words.answer({ ...press, queued })
    done.catch(() => {})
    await vi.waitFor(() => expect(queued).toHaveBeenCalledOnce())
    return {
      request,
      words,
      press,
      done,
      conditions,
      end: () => (ended = true),
      stop: () => (took = false),
      unpair: () => (allowed = false)
    }
  }

  it('is taken back once the phone is unpaired, and the request waits for him', async () => {
    const { request, words, done, conditions, unpair, end } = await queuedNote(
      askPermission(),
      'approved'
    )
    unpair()
    end()
    await expect(done).rejects.toThrow('permission changed')
    expect([decided, opened, closed]).toEqual([[], [], []])
    expect(cardOf(request.id)?.open).toBe(true)
    expect(cardOf(request.id)?.undelivered).toContain('permission changed')
    expect([words.deciding('draft-1'), conditions.size]).toEqual([false, 0])
  })

  it('settles the request once the chat takes it, not while it waits', async () => {
    const { request, done, conditions, end, unpair } = await queuedNote(askPermission(), 'approved')
    expect(decided).toEqual([])
    expect(cardOf(request.id)?.open).toBe(true)
    end()
    await done
    unpair()
    expect(decided).toEqual(['draft-1:approved'])
    expect([sent.length, conditions.size]).toEqual([1, 0])
    expect(cardOf(request.id)?.open).toBe(false)
  })

  it.each([
    ['a request', askPermission, 'approved' as const],
    ['a job', ask, undefined]
  ])('shows on the card of %s while it waits, and no longer once taken', async (_, card, by) => {
    const { request, done, end } = await queuedNote(card(), by)
    expect(cardOf(request.id)).toMatchObject({
      open: true,
      undelivered: expect.stringContaining('Your words: at night')
    })
    end()
    await done
    expect(cardOf(request.id)?.open).toBe(false)
    expect(db.listJournal({ source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE, status: 'open' })).toEqual(
      []
    )
  })

  it("keeps a job's card open through its newer reports, on its way and after it failed", async () => {
    const { request, done, unpair, end } = await queuedNote(ask())
    ask('Newer?')
    expect(cardOf(request.id)?.open).toBe(true)
    unpair()
    end()
    await expect(done).rejects.toThrow('permission changed')
    ask('Newest?')
    expect(cardOf(request.id)?.open).toBe(true)
    expect(cardOf(request.id)?.undelivered).toContain('Your words: at night')
    expect(opened).toEqual([])
  })

  it('has the same press made again wait with it, and the job’s next answer follow it', async () => {
    const { words, press, done, end } = await queuedNote(ask())
    const again = vi.fn()
    void words.answer({ ...press, queued: again })
    await vi.waitFor(() => expect(again).toHaveBeenCalledOnce())
    const next = ask('Newer?')
    const followed = words.answer({ entryId: next.id, text: 'Go on' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent).toHaveLength(1)
    end()
    await Promise.all([done, followed])
    expect(sent.map((turn) => turn.chat)).toEqual(['busy', 'busy'])
    expect(cardOf(next.id)?.open).toBe(false)
  })

  it.each([
    { why: 'the chat was stopped', open: false },
    { why: 'the chat was closed', open: false },
    { why: 'the phone was unpaired', open: true }
  ])('lets the job’s next answer go on or stay on its card when $why', async ({ why, open }) => {
    const { request, words, done, stop, unpair } = await queuedNote(ask())
    const next = ask('Newer?')
    const told = vi.fn()
    const press = { entryId: next.id, text: 'Go on', phone: PHONE, queued: told }
    const followed = words.answer(press).catch(() => null)
    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce())
    expect(cardOf(next.id)?.undelivered).toContain('Your words: Go on')
    if (why === 'the chat was stopped') {
      stop()
    } else if (why === 'the chat was closed') {
      tabs.delete('busy')
    } else {
      unpair()
    }
    await expect(done).rejects.toThrow('Not delivered')
    await followed
    expect(cardOf(request.id)?.undelivered).toContain('Your words: at night')
    expect(cardOf(next.id)?.open).toBe(open)
    expect(sent.map((turn) => turn.chat)).toEqual(open ? ['busy'] : ['busy', 'chat-1'])
    if (open) {
      expect(cardOf(next.id)?.undelivered).toContain('Your words: Go on')
    }
  })
})

it('a job’s answer from the phone that a stopped chat gave back stays on its card', async () => {
  const card = ask()
  tabs.add('stopped')
  state = () => 'held'
  const press = { entryId: card.id, text: 'Look into it', chat: 'stopped', phone: PHONE }
  await expect(service().answer(press)).rejects.toThrow('stopped')
  ask('Newer?')
  expect(cardOf(card.id)?.open).toBe(true)
  expect(cardOf(card.id)?.undelivered).toContain('Your words: Look into it')
})

describe('a phone that lost its permission while Orca+ was closed', () => {
  /** Orca+ quit at `during`; the next start finds the phone revoked. */
  async function restartRevoked(
    during: Partial<HqOwnerWordsDeps>,
    after: Partial<HqOwnerWordsDeps> = {}
  ) {
    const request = askPermission()
    const press = { entryId: request.id, text: 'at night', outcome: 'approved' as const }
    void service(during).answer({ ...press, phone: PHONE })
    const asked: unknown[] = []
    const restarted = service({
      // As the chat's queue does: what the chat took cannot be taken out of it.
      withdraw: async () => state('chat-1', 'op') !== 'accepted',
      phoneHolds: (phone, draft) => {
        asked.push([phone, draft])
        return false
      },
      ...after
    })
    return { request, restarted, asked }
  }

  it('has its saved note wait for the paired phones to be read, or to fail to, then refused', async () => {
    const { request } = await restartRevoked({ prepare: () => new Promise(() => {}) })
    const conditions = new Map<string, (() => boolean) | null>()
    let settled = false
    guardSavedNotes(
      {
        pulse: {
          getEntry: (id) => db.getJournalEntry(id),
          list: (query) => db.listJournal(query),
          record: (inputs) => db.recordJournal(inputs)
        },
        onlyWhile: (id, holds) => conditions.set(id, holds),
        // As with a list that never loaded: no phone is known.
        phoneHolds: () => false
      },
      () => settled
    )
    const [holds] = conditions.values()
    expect(() => holds?.()).toThrow('not read yet')
    settled = true
    expect(holds?.()).toBe(false)
    expect(cardOf(request.id)?.open).toBe(true)
  })

  it('has its answer to a job go nowhere either, a phone known by its pairing alone', async () => {
    const card = ask()
    const phone = { deviceId: 'phone', pairedAt: 1 }
    let quit = false
    const prepare = () => {
      quit = true
      return new Promise<void>(() => {})
    }
    void service({ prepare }).answer({ entryId: card.id, text: 'Look into it', phone })
    await vi.waitFor(() => expect(quit).toBe(true))
    const asked: unknown[] = []
    const phoneHolds = (pressed: unknown) => {
      asked.push(pressed)
      return false
    }
    service({ phoneHolds }).resume()
    await vi.waitFor(() => expect(cardOf(card.id)?.undelivered).toContain('permission changed'))
    // The phone cleared them when they joined the queue.
    expect(cardOf(card.id)?.undelivered).toContain('Your words: Look into it')
    expect([asked, sent]).toEqual([[phone], []])
    expect(cardOf(card.id)?.open).toBe(true)
  })

  it('has its saved note go nowhere, and the request waits for him', async () => {
    let quit = false
    const { request, restarted, asked } = await restartRevoked({
      prepare: () => {
        quit = true
        return new Promise(() => {})
      }
    })
    await vi.waitFor(() => expect(quit).toBe(true))
    state = () => 'unknown'
    restarted.resume()
    await vi.waitFor(() => expect(cardOf(request.id)?.undelivered).toBeDefined())
    expect(asked).toEqual([[PHONE, 'draft-1']])
    expect([sent, decided]).toEqual([[], []])
    expect(cardOf(request.id)?.open).toBe(true)
    expect(restarted.deciding('draft-1')).toBe(false)
  })

  it('has a note its chat already took settle the request, not leave it to be sent twice', async () => {
    const { restarted } = await restartRevoked(
      { state: () => new Promise(() => {}) },
      { withdraw: async () => false, standing: async () => 'accepted' }
    )
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    restarted.resume()
    await vi.waitFor(() => expect(decided).toEqual(['draft-1:approved']))
    expect(sent).toHaveLength(1)
  })

  it.each([
    { ends: 'accepted' as const, open: false, settled: ['draft-1:approved'] },
    { ends: 'none' as const, open: true, settled: [] }
  ])(
    'keeps the request locked while its note is still being handed over, until it is $ends',
    async ({ ends, open, settled }) => {
      let where: Awaited<ReturnType<HqOwnerWordsDeps['standing']>> = 'waiting'
      let reads = 0
      const { request, restarted } = await restartRevoked(
        { state: () => new Promise(() => {}) },
        {
          state: async () => 'waiting',
          withdraw: async () => false,
          standing: async () => {
            reads += 1
            return where
          },
          wait: () => new Promise((resolve) => setTimeout(resolve, 1))
        }
      )
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      restarted.resume()
      // More reads than any count of tries: only the chat's own answer ends this.
      await vi.waitFor(() => expect(reads).toBeGreaterThan(12))
      expect(restarted.deciding('draft-1')).toBe(true)
      await expect(
        restarted.answer({ entryId: request.id, text: 'no', outcome: 'rejected' })
      ).rejects.toThrow('still on its way')
      where = ends
      await vi.waitFor(() => expect(restarted.deciding('draft-1')).toBe(false))
      expect(cardOf(request.id)?.open).toBe(open)
      expect(decided).toEqual(settled)
      expect(sent).toHaveLength(1)
    }
  )

  it('tells him to look in the chat when it can never say whether it took the note', async () => {
    const { request, restarted } = await restartRevoked(
      { state: () => new Promise(() => {}) },
      { withdraw: async () => false, standing: async () => 'unknown' }
    )
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    restarted.resume()
    await vi.waitFor(() => expect(cardOf(request.id)?.undelivered).toContain('may already have'))
    expect(cardOf(request.id)?.open).toBe(true)
    expect([sent.length, decided]).toEqual([1, []])
  })
})

it('a request no chat made is decided only once a chat has the note', async () => {
  const request = askPermission()
  const press = { entryId: request.id, text: 'After six', outcome: 'approved' as const }
  state = () => 'rejected'
  await expect(service().answer(press)).rejects.toThrow('refused')
  expect(decided).toEqual([])
  state = () => 'accepted'
  await service().answer(press)
  expect(decided).toEqual(['draft-1:approved'])
  expect(opened).toEqual(['chat-1'])
  // Pressed again before the draft's own sync: it is closed already, and nothing goes out twice.
  const count = sent.length
  await service().answer(press)
  await expect(service().answer({ ...press, outcome: 'rejected' })).rejects.toThrow(
    'already answered'
  )
  expect(sent).toHaveLength(count)
})

it('a chat that took a note is not waited for as a new one when Approve follows', async () => {
  const request = askPermission()
  await service().answer({ entryId: request.id, text: 'Look first' })
  state = () => 'waiting'
  await service().answer({ entryId: request.id, text: 'After six', outcome: 'approved' })
  expect(decided).toEqual(['draft-1:approved'])
  expect(sent.map((turn) => turn.chat)).toEqual(['chat-1', 'chat-1'])
})

it.each([
  ['may have them already', 'unsure', 1],
  ['is proven not to have them', 'refused', 2]
] as const)(
  'after a restart words go under a new id only if the chat %s',
  async (_, first, ids) => {
    const card = ask()
    void service({ state: () => new Promise<never>(() => {}) }).answer({
      entryId: card.id,
      text: 'Fix it'
    })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    db.close()
    db = openDb()
    const tried = sent.map((turn) => turn.id)
    state = () => (tried.length > 2 ? 'accepted' : 'unknown')
    const restarted = service({
      deliver: async (_chat, _prompt, id) => (tried.push(id) > 2 ? 'taken' : first)
    })
    await restarted.answer({ entryId: card.id, text: 'Fix it' })
    expect(tried).toHaveLength(3)
    expect(new Set(tried).size).toBe(ids)
    expect(opened).toEqual(['chat-1'])
    expect(cardOf(card.id)?.open).toBe(false)
  }
)

it('a chat whose setup a quit interrupted is used, not replaced', async () => {
  const card = ask()
  const prepare = vi.fn(() => new Promise<never>(() => {}))
  void service({ prepare }).answer({ entryId: card.id, text: 'Fix it' })
  await vi.waitFor(() => expect(prepare).toHaveBeenCalled())
  db.close()
  db = openDb()
  await service().answer({ entryId: card.id, text: 'Fix it' })
  expect(opened).toEqual(['chat-1'])
  expect(sent).toHaveLength(1)
})

it('a request decided elsewhere meanwhile closes as it was decided, and he is told', async () => {
  const request = askPermission()
  await expect(
    service({ decide: () => 'dropped' }).answer({
      entryId: request.id,
      text: 'After six',
      outcome: 'approved'
    })
  ).rejects.toThrow('already rejected')
  expect(db.getJournalEntry(request.id)?.status).toBe('dropped')
  expect(cardOf(request.id)?.undelivered).toBeUndefined()
})

it("only the host's journal proves that a refused id brought nothing", async () => {
  const proof = (kind: string) => refusalProof(async () => ({ kind }))
  expect(await proof('absent')).toBe('refused')
  expect(await proof('refused')).toBe('refused')
  expect(await proof('unknown')).toBe('unsure')
  expect(await proof('accepted')).toBe('unsure')
  expect(await refusalProof(() => Promise.reject(new Error('unreadable')))).toBe('unsure')
})

it('where the words are is what the chat’s host says of their id; no answer proves nothing', async () => {
  const read = async (kind: string) => wordsStanding(async () => ({ kind }))
  expect(await read('accepted')).toBe('accepted')
  expect(await read('waiting')).toBe('waiting')
  for (const kind of ['absent', 'refused', 'rejected', 'withdrawn']) {
    expect(await read(kind)).toBe('none')
  }
  for (const kind of ['unknown', 'unreadable']) {
    expect(await read(kind)).toBe('unknown')
  }
  const failed = wordsStanding(async () => {
    throw new Error('no journal')
  })
  expect(await failed).toBe('unknown')
})
