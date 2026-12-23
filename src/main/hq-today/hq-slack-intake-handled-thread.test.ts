import { describe, expect, it } from 'vitest'
import { hqUnassigned, hqTriageCandidate } from './hq-router-triage'
import { hqDirectCard, hqReadRequests } from './hq-slack-request-cards'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { readHqIntake } from '../../shared/hq-slack-intake'
import type { RouterThreadState } from '../orca-plus/pulse/pulse-router-thread-state'

const AT = 1_792_600_100_000
const ROOT = `${AT / 1000 - 600}.000100`
const HANDLED: RouterThreadState = { handled: true, waiting: false, ours: null }

function reply(text: string, ours: string | null = 'Done, the export works again'): HqIntakeDraft {
  return {
    channel: 'D0ANN01',
    ts: `${AT / 1000}.000100`,
    threadTs: ROOT,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    via: 'mention',
    directRequest: true,
    text,
    links: [],
    files: [],
    permalink: null,
    at: AT,
    ...(ours ? { talk: [{ ts: ROOT, at: AT - 600_000, root: null, mine: true, text: ours }] } : {})
  }
}

function read(
  draft: HqIntakeDraft,
  state: RouterThreadState | null,
  options: { marks?: HqIntakeDraft[]; raised?: Map<string, string | null> } = {}
) {
  const notes: string[] = []
  const deps: HqSlackIntakeDeps = {
    read: async () => null,
    raised: () => options.raised ?? new Map(),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    sync: () => undefined,
    now: () => AT + 1_000,
    noteMark: (_key, outcome) => void notes.push(outcome),
    threadState: () => state
  }
  const { mentioned } = hqReadRequests(deps, [draft], options.marks ?? [])
  return { cards: mentioned.map((one) => hqDirectCard(one)), notes }
}

const startsChat = (card: ReturnType<typeof hqDirectCard>): boolean =>
  hqTriageCandidate({ ...card, route: { ...hqUnassigned('No active chat'), scope: 'room' } })

const REMARK = 'Ну вот такая у них система'
const DOUBT = 'Отчёт лежит у бухгалтерии с 14 числа'
const REQUEST = 'Проверь, пожалуйста, выгрузку ещё раз'

describe('a reply in a thread already handled', () => {
  it('a reply with no request in a handled thread raises no card and starts no chat', () => {
    const { cards, notes } = read(reply(REMARK), HANDLED)
    expect(cards).toEqual([])
    expect(notes).toEqual(['no card: no request in a handled thread'])
  })

  it('a doubtful reply in a handled thread keeps its card and starts no chat', () => {
    const [card] = read(reply(DOUBT), HANDLED).cards
    expect(card.text).toBe(DOUBT)
    expect(startsChat(card)).toBe(false)
    // The card is rebuilt from the inbox row and from the next poll's draft.
    const saved = readHqIntake(JSON.stringify(card))
    expect(saved?.noStart).toBe(true)
    expect(hqDirectCard(reply(DOUBT), saved ?? undefined).noStart).toBe(true)
  })

  it('a request goes on as before', () => {
    const [card] = read(reply(REQUEST), HANDLED).cards
    expect(card.noStart).toBeUndefined()
    expect(startsChat(card)).toBe(true)
  })

  it.each([
    ['the records could not be read', reply(REMARK), null],
    ['the thread is not handled', reply(REMARK), { ...HANDLED, handled: false }],
    ['we wait for an answer there', reply(REMARK), { ...HANDLED, waiting: true }],
    ['the owner asked by hand', reply(REMARK, 'Что у них там за система?'), HANDLED]
  ])('the same words go on as before when %s', (_why, draft, state) => {
    const { cards } = read(draft, state)
    expect(cards).toHaveLength(1)
    expect(cards[0].noStart).toBeUndefined()
  })

  it('keeps the card when our own lines in the thread were not read', () => {
    expect(read(reply(REMARK, null), HANDLED).cards).toMatchObject([{ noStart: true }])
  })

  it('the owner’s mark and a card already up are never dropped', () => {
    const draft = reply(REMARK)
    expect(read(draft, HANDLED, { marks: [draft] }).cards[0].noStart).toBeUndefined()
    const raised = new Map([
      [`hq-intake:${draft.channel}:${draft.ts}`, JSON.stringify(hqDirectCard(draft))]
    ])
    expect(read(draft, HANDLED, { raised }).cards).toHaveLength(1)
  })
})
