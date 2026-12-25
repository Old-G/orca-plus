import { expect, it, vi } from 'vitest'
import { HQ_INCOMING_REVIEW_ACTION } from '../../shared/hq-incoming-review'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { hqJoinDm } from '../../shared/hq-dm-burst-parts'
import type { OgeAnswer, OgeHints, OgeTalk } from '../../shared/oge-answer'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { ogeView } from './oge-view'

vi.mock('./oge-folds', () => ({ OGE_FOLDS: true }))

const T0 = 1_800_000_000_000

function card(n: number, over: Partial<HqIntake> = {}): PulseInboxItem {
  const intake: HqIntake = {
    channel: 'D1',
    ts: `${1_800_000_000 + n}.000100`,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm',
    text: `message ${n}`,
    links: [],
    files: [],
    permalink: `https://acme.slack.com/archives/D1/p${1_800_000_000 + n}000100`,
    at: T0 + n * 1000,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: `message ${n}`,
    ...over
  }
  const bell = hqIntakeBellItem(intake)
  return {
    id: `i${n}`,
    kind: bell.kind,
    title: bell.title,
    body: bell.body ?? null,
    urgency: 'urgent',
    refKind: bell.refKind ?? null,
    refId: bell.refId ?? null,
    actions: bell.actions ?? [],
    dedupeKey: bell.dedupeKey ?? null,
    createdAt: T0 + n * 1000,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}
/** As the inbox lists them: newest first. */
const inbox = (...items: PulseInboxItem[]): PulseInboxItem[] =>
  [...items].sort((a, b) => b.createdAt - a.createdAt)
const talk = (id: string, ...cards: string[]): OgeTalk => ({ id, cards, needs: 'unsure' })
const says = (talks: OgeTalk[], hints: OgeHints = {}): OgeAnswer => ({ ok: true, talks, hints })
const ids = (rows: PulseInboxItem[]): string[] => rows.map((row) => row.id)
const route = (target: string): HqIntake['route'] => ({
  target,
  targetTitle: 'store/old',
  repoId: 'r1',
  project: null,
  level: 'worker',
  how: 'model',
  why: 'the model chose it',
  auto: false,
  alternatives: [],
  confidence: 0.6,
  model: 'jev'
})

it('every open card is seen or is a member of exactly one seen card', () => {
  const review = card(6)
  review.actions = [{ id: HQ_INCOMING_REVIEW_ACTION, label: 'Review' }]
  const rows = inbox(
    card(1),
    card(2),
    card(3, { authorSlackId: 'U2' }),
    card(4, { channel: 'D2' }),
    card(5, { sent: { chat: 'c1', title: null, at: T0 } as HqIntake['sent'] }),
    review,
    card(7, { newMark: true }),
    card(8, { directRequest: undefined }),
    card(9, { ts: '1800000001.000100' }),
    card(10),
    card(11),
    card(12, { authorSlackId: null }),
    { ...card(13), kind: 'hq-report' },
    card(14, { notMine: [{ chat: 'c1', title: null, reason: '' }] })
  )
  const all = rows.map((row) => row.id)
  const answer = says([talk('a', ...all.filter((id) => id !== 'i11')), talk('b', 'i10', 'i11')])
  for (const read of [rows, rows.slice(0, 5), rows.slice(-4), rows.toReversed()]) {
    const seen = ogeView(read, answer, rows).rows
    for (const { id } of read) {
      expect(
        seen.filter((row) =>
          row.engine ? row.engine.members.some((member) => member.id === id) : row.id === id
        ),
        id
      ).toHaveLength(1)
    }
    expect(new Set(ids(seen)).size).toBe(seen.length)
  }
  const seen = ogeView(rows, answer).rows
  expect(ids(seen)).toEqual(all.filter((id) => id !== 'i2'))
  expect(seen.find((row) => row.id === 'i1')?.engine?.members).toEqual(
    [1, 2].map((n) => ({ id: `i${n}`, refId: card(n).refId }))
  )
})

it("the old router's view is the input itself", () => {
  const rows = inbox(card(1), card(2))
  expect(ogeView(rows, null).rows).toBe(rows)
  expect(ogeView(rows, says([])).rows).toEqual(rows)
})

it('a folded card keeps the head, and carries every message whole', () => {
  const rows = inbox(
    { ...card(1), readAt: T0 },
    card(2, { channel: 'D2' }),
    card(3, { byHand: true, links: ['https://acme.test/3'] }),
    // Found late: said before the head, yet its card came last.
    card(4, { ts: '1799999000.000100', at: T0 - 1_000_000 })
  )
  const seen = ogeView(rows, says([{ ...talk('a', 'i1', 'i3', 'i4'), needs: 'work' }])).rows
  expect(ids(seen)).toEqual(['i1', 'i2'])
  expect(seen[0]).toMatchObject({
    createdAt: T0 + 4000,
    readAt: null,
    dedupeKey: card(1).dedupeKey
  })
  expect(seen[0].engine?.needs).toBe('work')
  const intake = readHqIntake(seen[0].refId)
  expect(intake).toMatchObject({
    ts: '1800000001.000100',
    text: 'message 1\nmessage 4\nmessage 3',
    more: ['1799999000.000100', '1800000003.000100'],
    links: ['https://acme.test/3'],
    byHand: true
  })
  expect(intake?.dmParts).toHaveLength(3)
})

it('shows the chat OGE names, and the router’s where OGE knows none or it said «not mine»', () => {
  const at = (trust: 'exact' | 'hint' | 'sort', over: Partial<HqIntake> = {}) => {
    const hint = { trust, chat: trust === 'sort' ? null : 'c-oge', name: 'store/labels' }
    const [row] = ogeView(
      [card(1, { route: route('c-old'), ...over })],
      says([], { i1: hint })
    ).rows
    return { row, route: readHqIntake(row.refId)?.route }
  }
  expect(at('exact').route).toMatchObject({
    target: 'c-oge',
    targetTitle: 'store/labels',
    how: 'ref',
    auto: false,
    alternatives: [{ sessionId: 'c-old' }]
  })
  expect(at('exact').row.body).toContain('store/labels')
  expect(at('hint').route).toMatchObject({ target: 'c-oge', guessedChat: true })
  expect(at('sort').route?.target).toBe('c-old')
  expect(at('sort').row.engine).toMatchObject({ trust: 'sort', chat: null })
  const refused = { notMine: [{ chat: 'c-oge', title: null, reason: '' }] }
  expect(at('exact', refused).route?.target).toBe('c-old')
  expect(at('exact', { route: undefined }).route?.target).toBe('c-oge')
})

it('two records that name different chats are not folded', () => {
  const exact = (chat: string) => ({ trust: 'exact' as const, chat, name: null })
  const rows = inbox(card(1), card(2))
  const seen = ogeView(rows, says([talk('a', 'i1', 'i2')], { i1: exact('c1'), i2: exact('c2') }))
  expect(seen.rows.map((row) => row.engine?.chat)).toEqual(['c2', 'c1'])
})

const note = (n: number, over: Partial<HqIntake> = {}): PulseInboxItem =>
  card(n, {
    channel: 'gitlab',
    ts: `note:${n}`,
    author: 'Ann',
    authorSlackId: null,
    authorId: 'ann',
    venue: 'channel',
    via: undefined,
    directRequest: undefined,
    permalink: `https://gitlab.com/acme/app/-/merge_requests/7#note_${n}`,
    ...over
  })
const sizes = (rows: PulseInboxItem[]) => rows.map((row) => row.engine?.members.length ?? 0)

it('two GitLab lines of one author fold into one card', () => {
  const clickup = (n: number) =>
    note(n, {
      channel: 'clickup',
      ts: `comment:${n}`,
      authorId: '42',
      permalink: `https://app.clickup.com/t/abc?comment=${n}`
    })
  for (const make of [note, clickup]) {
    const { rows } = ogeView(inbox(make(1), make(2)), says([talk('a', 'i1', 'i2')]))
    expect(sizes(rows)).toEqual([2])
    expect(readHqIntake(rows[0].refId)?.text).toBe('message 1\nmessage 2')
  }
})

it('external cards of different authors stay apart', () => {
  const rows = inbox(
    note(1),
    note(2, { authorId: 'ann.b' }),
    note(3, { permalink: 'https://gitlab.acme.test/acme/app/-/merge_requests/7#note_3' }),
    note(4, { sourceAccount: 'other' }),
    note(5, { channel: 'clickup', ts: 'comment:5' })
  )
  const seen = ogeView(rows, says([talk('a', 'i1', 'i2', 'i3', 'i4', 'i5')])).rows
  expect(sizes(seen)).toEqual([1, 1, 1, 1, 1])
})

it('an external card with no author id stays alone', () => {
  const nameless = { authorId: undefined, author: 'Someone' }
  const rows = inbox(note(1, nameless), note(2, nameless), note(3))
  expect(sizes(ogeView(rows, says([talk('a', 'i1', 'i2', 'i3')])).rows)).toEqual([1, 1, 1])
  const letter = { channel: 'gmail', authorId: 'ann@acme.test' }
  const mail = inbox(note(1, letter), note(2, letter))
  expect(ogeView(mail, says([talk('a', 'i1', 'i2')])).rows).toEqual(mail)
})

it('a joined line lifts the folded card to the top', () => {
  const answer = says([talk('a', 'i1', 'i4'), talk('b', 'i2')])
  const quiet = { ...card(5, { channel: 'D5' }), urgency: 'normal' as const }
  const other = card(3, { channel: 'D3' })
  const before = [other, card(2, { channel: 'D2' }), card(1), quiet]
  expect(ids(ogeView(before, answer).rows)).toEqual(['i3', 'i2', 'i1', 'i5'])
  const joinedRow = ogeView([card(4), ...before], answer).rows
  expect(ids(joinedRow)).toEqual(['i1', 'i3', 'i2', 'i5'])
  // The time of its newest card, so the popup comes back for it.
  expect(joinedRow[0].createdAt).toBe(card(4).createdAt)
  // The collector writes a reply into the open row itself: the row's own time stays.
  const grown = card(2, { channel: 'D2', more: ['1800000009.000100'], lastAt: T0 + 9000 })
  expect(ids(ogeView([other, grown, card(1), quiet], answer).rows)).toEqual([
    'i2',
    'i3',
    'i1',
    'i5'
  ])
})

it('a closed chat is never the address of a card', () => {
  const closed = { trust: 'exact' as const, chat: 'c-closed', name: 'store/old', work: 'Labels' }
  for (const old of [route('c-old'), undefined]) {
    const [row] = ogeView([card(1, { route: old })], says([], { i1: closed })).rows
    expect(readHqIntake(row.refId)?.route?.target).toBe(old?.target)
    expect(row.engine).toMatchObject({ chat: 'c-closed', work: 'Labels' })
  }
})

it('a GitLab card keeps the address of the router: its room cannot be checked', () => {
  const open = { trust: 'exact' as const, chat: 'c-oge', name: 'store/labels' }
  const [row] = ogeView([note(1, { route: route('c-old') })], says([], { i1: open })).rows
  expect(readHqIntake(row.refId)?.route?.target).toBe('c-old')
})

it('with the old router the order is what it was', () => {
  const rows = inbox(card(1, { lastAt: T0 + 9_000_000 }), card(2), note(3))
  expect(ogeView(rows, null).rows).toBe(rows)
  expect(ogeView(rows, { ok: false, why: 'stale' }).rows).toBe(rows)
})

it('a work with an open chat shows no closed note', () => {
  const hint = { trust: 'exact' as const, chat: 'c1', name: 'store/labels' }
  const seen = (work: object, isOpen: boolean | null) =>
    ogeView([card(1)], says([], { i1: { ...hint, ...work } }), undefined, () => isOpen).rows[0]
  expect(seen({}, true).engine).not.toHaveProperty('work')
  // OGE's file is older than the chat's reopening.
  const reopened = seen({ work: 'Labels' }, true)
  expect(reopened.engine).not.toHaveProperty('work')
  expect(reopened.engine).not.toHaveProperty('closed')
  expect(seen({ work: 'Labels' }, false).engine).toMatchObject({ work: 'Labels', closed: true })
  // OGE knows the work and no chat of it.
  const [none] = ogeView(
    [card(1)],
    says([], { i1: { trust: 'sort', chat: null, name: null, work: 'Labels' } })
  ).rows
  expect(none.engine?.work).toBe('Labels')
})

it('the old router’s own closed chat stays its address', () => {
  const hint = { trust: 'exact' as const, chat: 'c1', name: 'store/labels' }
  const own = card(1, { route: route('c1') })
  const [row] = ogeView([own], says([], { i1: hint }), undefined, () => false).rows
  expect(row.refId).toBe(own.refId)
})

it('a folded card shows every request whole where a press closes them all', () => {
  const long = `first ${'x'.repeat(400)}`
  const rows = inbox(card(1, { text: long }), card(2, { text: 'the second request' }))
  const [folded] = ogeView(rows, says([talk('a', 'i1', 'i2')])).rows
  expect(folded.body).toContain(`${long}\nthe second request`)
  expect(ogeView(rows, says([talk('a', 'i1')])).rows.find((row) => row.id === 'i1')?.body).toBe(
    rows.find((row) => row.id === 'i1')!.body
  )
})

/** The card after a new request joined it: the same id, a newer time, unread again. */
function raisedCard(n: number, at: number, over: Partial<HqIntake> = {}): PulseInboxItem {
  const own = readHqIntake(card(n, over).refId)!
  const ask = readHqIntake(card(at, { ...over, text: 'Can you send the box too?' }).refId)!
  const intake = hqJoinDm([own, { ...ask, joined: true as const }])
  return {
    ...card(n, over),
    refId: hqIntakeBellItem(intake).refId ?? null,
    createdAt: T0 + at * 1000
  }
}

it('a raised head stays the head of its pile, on top and by the new time', () => {
  const answer = says([talk('t', 'i1', 'i2'), talk('u', 'i3')])
  const other = card(3, { authorSlackId: 'U2' })
  const { rows } = ogeView(inbox(raisedCard(1, 9), card(2), other), answer)
  expect(ids(rows)).toEqual(['i1', 'i3'])
  expect(rows[0].engine?.members.map(({ id }) => id)).toEqual(['i1', 'i2'])
  expect(rows[0].createdAt).toBe(T0 + 9000)
})

it('a raised later card lifts the pile without taking the place of its head', () => {
  const answer = says([talk('t', 'i1', 'i2')])
  const read = { ...card(1), readAt: T0 + 5000 }
  const { rows } = ogeView(inbox(read, raisedCard(2, 9)), answer)
  expect(ids(rows)).toEqual(['i1'])
  expect(rows[0]).toMatchObject({ createdAt: T0 + 9000, readAt: null })
  expect(rows[0].body).toContain('Can you send the box too?')
})

it('an old message found late stays behind the head after it is raised', () => {
  // i2 was said before i1 and found after it.
  const late = { at: T0 - 60_000, dmSeenAt: T0 + 2000 }
  const answer = says([talk('t', 'i1', 'i2')])
  const { rows } = ogeView(inbox(card(1), raisedCard(2, 9, late)), answer)
  expect(ids(rows)).toEqual(['i1'])
})
