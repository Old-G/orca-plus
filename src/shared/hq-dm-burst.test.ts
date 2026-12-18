import { describe, expect, it } from 'vitest'
import {
  HQ_DM_BURST_GAP_MS,
  hqDmOwnerLatest,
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

  it('drops the burst the owner answered but not the one after his reply', () => {
    const owner = [{ at: 1030 * 1000, root: null }]
    const { drafts, ownerLatest } = hqFoldDmBursts([
      { ...msg(0, 'вопрос'), ownerReplies: owner },
      { ...msg(60, 'ещё вопрос'), ownerReplies: owner }
    ])
    expect(drafts.map((d) => d.ts)).toEqual(['1060.000100'])
    expect(ownerLatest.get('D1|')).toBe(1030 * 1000)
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
    const replied = hqFoldDmBursts(
      [{ ...msg(0, 'первый вопрос'), ownerReplies: [{ at: 1200 * 1000, root: null }] }],
      new Set(),
      closed
    )
    expect(replied.ownerLatest.get('D1|')).toBe(1200 * 1000)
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

describe('hqDmOwnerLatest (Codex 18.12)', () => {
  const latest = new Map([
    ['D1|R1', 5],
    ['D1|', 3],
    ['D1|100.1', 7]
  ])
  it('a thread card counts only replies in its thread', () => {
    expect(hqDmOwnerLatest(latest, { channel: 'D1', ts: 'x', threadTs: 'R2' })).toBe(0)
    expect(hqDmOwnerLatest(latest, { channel: 'D1', ts: 'x', threadTs: 'R1' })).toBe(5)
  })
  it('a top-level card counts the top level and the threads of its own messages', () => {
    expect(hqDmOwnerLatest(latest, { channel: 'D1', ts: '99.1', threadTs: null })).toBe(3)
    expect(hqDmOwnerLatest(latest, { channel: 'D1', ts: '99.1', more: ['100.1'] })).toBe(7)
  })
})
