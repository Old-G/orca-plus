import { describe, expect, it } from 'vitest'
import { hqUnassigned, hqTriageCandidate } from './hq-router-triage'
import { hqDirectCard, hqReadRequests } from './hq-slack-request-cards'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { readHqIntake } from '../../shared/hq-slack-intake'
import type { RouterThreadState } from '../orca-plus/pulse/pulse-router-thread-state'

const AT = 1_792_600_100_000
const ROOT = `${AT / 1000 - 600}.000100`
const HANDLED: RouterThreadState = { handled: true, waiting: false, ours: [] }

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
  draft: HqIntakeDraft | HqIntakeDraft[],
  state: RouterThreadState | null,
  options: { marks?: HqIntakeDraft[] } = {}
) {
  const notes: string[] = []
  const deps: HqSlackIntakeDeps = {
    read: async () => null,
    raised: () => new Map(),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    sync: () => undefined,
    now: () => AT + 60_000,
    noteMark: (_key, outcome) => void notes.push(outcome),
    threadState: () => state
  }
  const { mentioned } = hqReadRequests(deps, [draft].flat(), options.marks ?? [])
  return { cards: mentioned.map((one) => hqDirectCard(one)), notes }
}

const startsChat = (card: ReturnType<typeof hqDirectCard>): boolean =>
  hqTriageCandidate({ ...card, route: { ...hqUnassigned('No active chat'), scope: 'room' } })

const REMARK = 'Ну вот такая у них система'
const DOUBT = 'Отчёт лежит у бухгалтерии с 14 числа'
const REQUEST = 'Проверь, пожалуйста, выгрузку ещё раз'

describe('a reply in a thread already handled', () => {
  it('a reply with no request in a handled thread raises no card and starts no chat', () => {
    const { cards, notes } = read(reply('Спасибо, понял', 'Готово'), HANDLED)
    expect(cards).toEqual([])
    expect(notes).toEqual(['no card: closing words, no open question before them'])
    // Another log has not heard it: what was noted belongs to the log, not to the process.
    expect(read(reply('Спасибо, понял', 'Готово'), HANDLED).notes).toEqual(notes)
  })

  it.each([
    'Нужен доступ к таблице',
    'Жду отчёт',
    'Ссылка битая',
    'Заказ завис',
    'Клиент ждёт ответа',
    'Отмена заказа'
  ])('a request without cue words in a handled thread is never dropped: %s', (text) => {
    expect(read(reply(text), HANDLED).cards).toMatchObject([{ text }])
  })

  it.each([[['Выкатываем сегодня?', 'Там ещё две правки']], [['Предлагаю выкатить завтра']]])(
    'a yes to our proposal is never dropped: %j',
    (ours) => {
      const talk = ours.map((text, i) => ({
        ts: i ? `${AT / 1000 - 600 + i}.000100` : ROOT,
        at: AT - 600_000 + i * 1000,
        root: i ? ROOT : null,
        mine: true,
        text
      }))
      expect(read({ ...reply('Да'), talk }, HANDLED).cards).toMatchObject([{ text: 'Да' }])
      const [card] = read({ ...reply('Да, выкатывайте'), talk }, HANDLED).cards
      expect(startsChat(card)).toBe(true)
    }
  )

  it('a yes starts its chat when only our records hold the proposal', () => {
    const state = { ...HANDLED, ours: ['Там ещё две правки', 'Предлагаю выкатить завтра'] }
    const [card] = read(reply('Да, выкатывайте', null), state).cards
    expect(startsChat(card)).toBe(true)
  })

  it('a yes folded behind another message starts its chat', () => {
    const talk = [
      { ts: ROOT, at: AT - 600_000, root: null, mine: true, text: 'Предлагаю выкатить завтра' }
    ]
    const thanks = { ...reply('Спасибо'), talk }
    const at = AT + 20_000
    const yes = { ...reply('Да, выкатывайте'), talk, at, ts: `${at / 1000}.000100` }
    const cards = read([thanks, yes], HANDLED).cards
    expect(cards).toMatchObject([{ more: [yes.ts] }])
    expect(startsChat(cards[0])).toBe(true)
  })

  it('a yes sent in two messages still answers our question', () => {
    const talk = [
      { ts: ROOT, at: AT - 600_000, root: null, mine: true, text: 'Выкатываем сегодня?' },
      { ts: '1.1', at: AT - 500_000, root: ROOT, mine: true, text: 'Там ещё две правки' },
      { ts: '1.2', at: AT - 400_000, root: ROOT, mine: false, text: 'Да' }
    ]
    const [card] = read({ ...reply('Выкатывайте'), talk }, HANDLED).cards
    expect(startsChat(card)).toBe(true)
  })

  it('a doubtful reply in a handled thread keeps its card and starts no chat', () => {
    const [card] = read(reply(DOUBT), HANDLED).cards
    expect(card.text).toBe(DOUBT)
    expect(startsChat(card)).toBe(false)
    expect(readHqIntake(JSON.stringify(card))?.noStart).toBe(true)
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

  it('the owner’s mark stands over the rule', () => {
    const draft = { ...reply(REMARK), noStart: true as const }
    expect(read(draft, HANDLED, { marks: [draft] }).cards[0].noStart).toBeUndefined()
  })
})
