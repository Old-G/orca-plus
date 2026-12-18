import { describe, expect, it } from 'vitest'
import {
  HQ_DM_BURST_GAP_MS,
  hqDmNeedsReview,
  hqFoldDmBursts,
  hqIsDmNoise,
  type HqDmBurstDraft
} from './hq-dm-burst'
import { hqIntakeKey } from './hq-slack-intake'

describe('hqIsDmNoise', () => {
  it.each([
    'ok',
    'ОК',
    'окей',
    'Спасибо!',
    'спасибочки :hugging_face:',
    'thanks',
    'да',
    'ага',
    'понял',
    'привет',
    '?',
    '🙏',
    ':white_check_mark:',
    'вроде ок',
    'почитал',
    'хорошо',
    'супер',
    'Анна, теперь все отлично, большое спасибо!',
    'Да, уже лучше',
    'Все хорошо, я тоже не считала это, как все восприняли',
    'Анна, спасибо за помощь 🙏',
    'great, thanks so much',
    'ok sounds good',
    'great work'
  ])('%s is noise', (text) => expect(hqIsDmNoise(text)).toBe(true))

  it.each([
    'привет! посмотри плиз DEV-20390',
    'получается сейчас будет теневой режим',
    'да, но когда это будет готово к релизу',
    'а я выше написала, нам звонят по Хануке…',
    'Вот как раз новый такой запрос Мне его брать в работу или ИИшка возьмёт?',
    'мне тут нужно понимание ревьювер принял или нет',
    'вот к примеру таска',
    'хорошо, давай завтра созвонимся по задаче',
    'ок, но поправь срок в DEV-123',
    'спасибо, вот ссылка https://x.y/z',
    // Codex 18.12: an acknowledgement in front of a request does not make it small talk.
    'ok send me the file',
    'ок, документы не готовы',
    'хорошо, оплаты нет',
    'хорошо, вышли договор',
    'ок, отправь счёт',
    'great, share the doc',
    'ладно, глянь макет'
  ])('%s is not noise', (text) => expect(hqIsDmNoise(text)).toBe(false))
})

describe('hqFoldDmBursts', () => {
  const msg = (sec: number, text: string): HqDmBurstDraft => ({
    channel: 'D1',
    ts: `${1000 + sec}.000100`,
    threadTs: null,
    authorSlackId: 'U1',
    author: 'A',
    venue: 'dm',
    text,
    links: [],
    files: [],
    at: (1000 + sec) * 1000,
    via: 'mention',
    directRequest: true
  })

  it('splits only when the gap between consecutive messages passes the limit', () => {
    const gap = HQ_DM_BURST_GAP_MS / 1000
    const { drafts } = hqFoldDmBursts([msg(0, 'a b c'), msg(gap, 'd'), msg(gap * 2 + 1, 'e f g')])
    expect(drafts.map((d) => d.ts)).toEqual(['1000.000100', `${1000 + gap * 2 + 1}.000100`])
    expect(drafts[0].more).toEqual([`${1000 + gap}.000100`])
  })

  it('splits at a turn from the owner without guessing which message it answered', () => {
    const owner = [{ at: 1030 * 1000, root: null }]
    const { drafts } = hqFoldDmBursts([
      { ...msg(0, 'вопрос'), ownerReplies: owner },
      { ...msg(60, 'ещё вопрос'), ownerReplies: owner }
    ])
    expect(drafts.map((d) => d.ts)).toEqual(['1000.000100', '1060.000100'])
    expect(drafts[0]).not.toHaveProperty('ownerReplies')
  })

  it('keeps a short aside with the explanation in its thread, without joining separate work', () => {
    const thread = (sec: number, text: string) => ({ ...msg(sec, text), threadTs: '900.000100' })
    const first = thread(
      0,
      'Доставка заказа задерживается до вечера, водитель предупредил диспетчера'
    )
    const detail = thread(16, 'Пробка у ворот склада 🚚')
    const question = thread(20, 'Когда релиз?')
    const next = thread(25, 'Кто дежурит?')
    const { drafts } = hqFoldDmBursts([first, detail, question, next])
    expect(drafts.map((entry) => entry.text)).toEqual([
      [first.text, detail.text].join('\n'),
      question.text,
      next.text
    ])
    expect(hqDmNeedsReview(drafts[0])).toBe(true)
    expect(hqDmNeedsReview(first)).toBe(false)
    expect(hqFoldDmBursts([msg(0, first.text), msg(16, detail.text)]).drafts).toHaveLength(2)
  })

  it.each([
    ['Доставка от <@UONE> задерживается до вечера', 'За складом <@UTWO>'],
    ['Доставка по DEV-101 задерживается до вечера', 'Задержка доставки DEV-102'],
    ['Когда пришлют документы?', 'Когда будет готово?'],
    ['Проверить договор или нет', 'Что с договором?']
  ])('keeps independent replies apart in the same thread for %s', (first, next) => {
    const drafts = [msg(0, first), msg(15, next)].map((part) => ({
      ...part,
      threadTs: '900.000100'
    }))
    expect(hqFoldDmBursts(drafts).drafts).toHaveLength(2)
  })
  it('keeps a message after a sent burst out of that burst', () => {
    const key = (ts: string) => hqIntakeKey({ channel: 'D1', ts })
    const closed = { heads: new Set([key('1000.000100')]), members: new Set([key('1030.000100')]) }
    const { drafts } = hqFoldDmBursts(
      [msg(0, 'первый вопрос'), msg(30, 'деталь'), msg(90, 'новый вопрос')],
      new Set(),
      closed
    )
    expect(drafts.map((d) => d.ts)).toEqual(['1000.000100', '1090.000100'])
    expect(drafts[0].more).toBeUndefined()
  })

  it.each([
    ['Когда релиз?', 'Доступ готов?'],
    ['Проверь выгрузку', 'Выдай доступ'],
    ['Проверь DEV-120', 'По DEV-121'],
    ['<@UONE> договор', '<@UTWO> счёт'],
    ['Проверь сборку', 'Кстати, почта лежит'],
    ['When is the release?', 'Is access ready?']
  ])('keeps %s separate from %s', (first, second) => {
    const { drafts } = hqFoldDmBursts([msg(0, first), msg(10, second)])
    expect(drafts.map((entry) => entry.text)).toEqual([first, second])
  })

  it('accepts only a specific answer and never persists the owner context', () => {
    const first = msg(0, 'Когда релиз?')
    const second = msg(10, 'Доступ готов?')
    const ownerReplies = [
      { at: first.at + 30_000, root: first.ts, text: 'Спасибо!' },
      { at: first.at + 32_000, root: null, text: 'Счёт оплачен' },
      { at: first.at + 35_000, root: second.ts, text: 'Доступ выдал' }
    ]
    const { drafts } = hqFoldDmBursts([{ ...first, ownerReplies }, second])
    expect(drafts).toEqual([first])
  })

  it('does not close both the root and a follow-up in its thread on one ambiguous reply', () => {
    const root = msg(0, 'Какой релиз?')
    const child = { ...msg(30, 'Когда релиз?'), threadTs: root.ts }
    const ownerReplies = [{ at: child.at + 30_000, root: root.ts, text: 'Релиз завтра' }]
    expect(hqFoldDmBursts([{ ...root, ownerReplies }, child]).drafts).toHaveLength(2)
  })

  it('does not fold a G-id conversation (it may be a private channel)', () => {
    const g = (sec: number) => ({
      ...msg(sec, 'вопрос по задаче'),
      channel: 'G1',
      venue: 'group' as const
    })
    const { drafts } = hqFoldDmBursts([g(0), g(30)])
    expect(drafts).toHaveLength(2)
  })
})
