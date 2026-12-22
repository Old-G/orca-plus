import { describe, expect, it } from 'vitest'
import { hqDmCloses } from './hq-dm-noise'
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
    'хорошо, что уточнила)',
    'Хорошо, что ты уточнила, спасибо!',
    'Все хорошо, я тоже не считала это, как все восприняли',
    'Анна, спасибо за помощь 🙏',
    'great, thanks so much',
    'ok sounds good',
    'great work'
  ])('%s is noise', (text) => expect(hqIsDmNoise(text)).toBe(true))

  it.each([
    'и тебе спасибо! дай знать если что-то надо уточнить',
    'Если что, пиши',
    'не за что',
    'No problem!',
    'thanks! let me know if you need anything else'
  ])('%s closes a conversation but stays readable as an answer', (text) => {
    expect([hqDmCloses(text), hqIsDmNoise(text)]).toEqual([true, false])
  })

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
    'ладно, глянь макет',
    'ок, до пятницы',
    'хорошо, акт подписали',
    'ок, тоже оплатили счёт',
    'Ок, счёт оплатил. Хорошо, что уточнила.',
    'хорошо, что оплатили счёт',
    'No problem, the invoice is paid',
    'хорошо, я тоже пришлю в среду',
    'дай знать, когда перезапустишь',
    'дай знать, если нужен доступ к отчёту',
    'напиши, если что-то не так',
    'спасибо! дай знать если что, я в отпуске до среды',
    'готово, дай знать если что',
    'please let me know when you rerun it'
  ])('%s is not noise', (text) =>
    expect([hqIsDmNoise(text), hqDmCloses(text)]).toEqual([false, false])
  )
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

  describe('closing words are judged by the conversation', () => {
    const said = (sec: number, mine: boolean, text: string, root: string | null = null) => ({
      ts: `${1000 + sec}.000100`,
      at: (1000 + sec) * 1000,
      root,
      mine,
      text
    })
    const shown = (
      text: string,
      talk: ReturnType<typeof said>[],
      root: string | null = null,
      asked: string[] = []
    ) =>
      hqFoldDmBursts(
        [{ ...msg(900, text), threadTs: root, talk }],
        new Set(),
        undefined,
        () => new Set(asked)
      ).drafts
    const question = said(0, true, 'Запускаем выгрузку сегодня?')
    const offer = 'и тебе спасибо! дай знать если что-то надо уточнить'

    it.each(['ок', 'да', 'хорошо', ':+1:'])('%s to an open question stays an answer', (text) => {
      const [card] = shown(text, [question])
      expect(card.text).toBe(text)
      expect(card).not.toHaveProperty('talk')
    })

    it.each([
      ['ок', [question, said(60, false, 'Да, запускай'), said(120, true, 'Запустил, спасибо')]],
      ['ок', [said(0, true, 'Выгрузка прошла, расхождений нет.')]],
      [offer, [question, said(60, false, 'Да, запускай'), said(120, true, 'Спасибо!')]],
      [offer, [question, said(60, false, 'Запускаем? Да, можно запускать после обеда.')]],
      ['спасибо!', [question]],
      ['no problem', [said(0, true, 'Спасибо за отчёт')]],
      ['шикарно! <@UOWNER> спасибо большое)', [said(0, true, 'Выгрузку включили.')]]
    ])('%s in a settled conversation gives no card', (text, talk) => {
      expect(shown(text, talk)).toEqual([])
    })

    it.each([
      ['«one moment» is no answer yet', [question, said(60, false, 'секунду')]],
      ['a counter-question is no answer', [question, said(60, false, 'какую именно?')]],
      ['a thanks is no answer', [question, said(60, false, 'спасибо')]],
      ['an offer to write is no answer', [question, said(60, false, 'Если что, пиши')]],
      [
        'the answer is about another thread',
        [
          said(-50, false, 'Привет'),
          said(0, true, 'Запускаем?', '900.000100'),
          said(60, false, 'Счёт отправила', '800.000100')
        ]
      ],
      ['nothing before it is visible', []],
      ['the owner asked to agree', [said(0, true, 'Нужно твоё согласие на выкатку.')]],
      ['it is asked without a mark', [said(0, true, 'Готово. Как думаешь, можно запускать')]],
      ['the question has no mark', [said(0, true, 'Когда запускаем')]],
      ['the owner proposed', [said(0, true, 'Давай запустим завтра.')]]
    ])('shows «да» when %s', (_why, talk) => {
      expect(shown('да', talk)).toHaveLength(1)
    })

    it.each([
      ['сделаю', [question]],
      ['сейчас посмотрю', []],
      ['сделаю в среду', [said(0, true, 'Проверь выгрузку.')]],
      ['всё отлично', [said(0, true, 'Проверь выгрузку, пожалуйста.')]],
      ['ок, <@UBOB>', [said(0, true, 'Выгрузку включили.')]],
      ['Хорошо', [said(0, true, 'Бери сам, как раньше. Когда закончу настройку, напишу.')]],
      ['сделаю))', [question, said(60, false, 'Да, давай на меня')]],
      ['спасибо, обращайся', [said(0, true, 'Можно писать тебе вечером?')]],
      ['обращайся', [said(0, true, 'Можно писать тебе вечером?')]],
      [':x:', [said(0, true, 'Отчёт готов.')]],
      [':question:', [said(0, true, 'Отчёт готов.')]],
      ['👎', [said(0, true, 'Отчёт готов.')]]
    ])('%s keeps its card', (text, talk) => {
      expect(shown(text, talk)).toHaveLength(1)
    })

    it('reads the thread, a question asked outside it, and an open waiting', () => {
      const root = '900.000100'
      const report = said(10, true, 'Отчёт готов.', root)
      expect(shown('ок', [report], root)).toEqual([])
      expect(shown('ок', [question], root)).toHaveLength(1)
      expect(shown('ок', [{ ...question, root }, said(-50, false, 'Привет')])).toHaveLength(1)
      const order = said(5, true, 'Жду твоё решение по выгрузке.')
      expect(shown('ок', [order], null, [`D1|${order.ts}`])).toHaveLength(1)
      const threaded = said(60, false, 'Да, запускай', question.ts)
      const report2 = said(120, true, 'Отчёт готов.')
      expect(shown('ок', [question, threaded, report2])).toEqual([])
      expect(shown('ок', [question, threaded])).toHaveLength(1)
    })

    it.each([
      'Тогда давай завтра в 11',
      'Ну давай созвонимся в 15',
      'Я предлагаю перенести релиз на среду',
      'Предлагаю: перенести релиз на среду',
      'Могу выкатить сегодня вечером',
      'Перенесём созвон на 15:00',
      'Если ты не против, выкачу сегодня',
      'Можно выкатывать сегодня',
      'Добавь Анну в канал релизов',
      'Залей отчёт в папку до пятницы',
      'Запусти выгрузку за ноябрь',
      'Верни доступ Ане',
      'Удали старые записи',
      'Напомни мне завтра про счёт',
      "So let's move it to Friday",
      "I'd suggest moving it to Friday",
      'I can deploy tonight',
      'Add Ann to the channel',
      'I need the November export',
      'תוסיף את אנה לערוץ',
      'בוא נדבר מחר ב-11',
      'אני מציע להעביר ליום רביעי',
      'תוכל לשלוח לי את הדוח היום',
      'Как тебе такой план:\n1. релиз в среду',
      'Что предлагаю:\nперенести релиз на среду',
      'Отчёт готов. Выкачу вечером.',
      'Отчёт готов, можно выкатывать',
      'Релиз не готов',
      'Ок?'
    ])('«да» after «%s» keeps its card', (text) => {
      expect(shown('да', [said(0, true, text)])).toHaveLength(1)
      // A report after it, in the same place or another, does not answer it.
      for (const root of [null, '900.000100']) {
        const talk = [said(0, true, text, root), said(60, true, 'Отчёт готов.')]
        expect(shown('да', talk)).toHaveLength(1)
      }
    })

    it.each([
      ['Выкатываем сегодня?', 'Я пока на встрече'],
      ['Выкатываем сегодня?', 'Добрый день'],
      ['Выкатываем сегодня?', 'Спрошу у Ани и вернусь'],
      ['Выкатываем сегодня?', 'Да, спрошу у Ани про выкатку'],
      ['Выкатываем сегодня?', 'Дай мне пару минут'],
      ['Can we deploy today?', 'In a meeting right now']
    ])('«%s» stays open after «%s», even once the owner says ok', (ask, aside) => {
      const talk = [said(0, true, ask), said(60, false, aside)]
      expect(shown('да', talk)).toHaveLength(1)
      expect(shown('да', [...talk, said(120, true, 'ок')])).toHaveLength(1)
    })

    it('one answer leaves the other question open', () => {
      const talk = [
        said(0, true, 'Бюджет 500 подтверждаешь?'),
        said(10, true, 'И скинь ссылку на макет'),
        said(60, false, 'Вот ссылка на макет')
      ]
      expect(shown('да', talk)).toHaveLength(1)
      const yes = [said(70, false, 'да'), said(80, true, 'Спасибо!')]
      expect(shown('да', [...talk, ...yes])).toHaveLength(1)
    })

    it('sees a question asked between two lines of one burst', () => {
      const root = '900.000100'
      const talk = [said(0, true, 'Отчёт готов.', root), said(910, true, 'Выкатываем сегодня?')]
      const burst = [msg(900, 'ок'), msg(950, 'да')].map((m) => ({ ...m, threadTs: root, talk }))
      expect(hqFoldDmBursts(burst).drafts).toHaveLength(1)
    })

    it('keeps a request, a deadline or a file next to closing words', () => {
      const talk = [said(0, true, 'Готово, спасибо')]
      expect(shown('спасибо! скинь отчёт, дай знать если что', talk)).toHaveLength(1)
      expect(shown('ок, до пятницы', talk)).toHaveLength(1)
      const file = { ...msg(900, 'спасибо'), files: ['report.csv'], talk }
      expect(hqFoldDmBursts([file]).drafts).toHaveLength(1)
    })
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

  it.each([
    ['No… ❌', 0],
    ['❌ No.', 0],
    ['Нет, не нужно 👎', 0],
    ['No, thanks :x:', 0],
    ['🚫 Not now!', 0],
    ['No :-1::skin-tone-4:', 0],
    ["Sorry, no, don't ⛔️", 0],
    ['No, but send me the log ❌', 1],
    ['No, but the log is empty ❌', 1],
    ['Нет, но пришли лог ❌', 1],
    ['No. Which build? ❌', 1],
    ['No, please resend the file ❌', 1],
    ['No ❓', 1],
    ['No ❌ ⁉️', 1],
    ['No :x: :interrobang:', 1],
    ['No ⚠️ ❌', 1],
    ['No access to the build ❌', 1],
    ['Нет доступа ❌', 1],
    ['The build is red ❌', 1],
    ['Sorry ❌', 1],
    ['❌', 1]
  ])('an owner reply «%s» leaves %i cards', (text, left) => {
    const ask = msg(0, 'Should we ship the build?')
    const ownerReplies = [{ at: ask.at + 30_000, root: ask.ts, text }]
    expect(hqFoldDmBursts([{ ...ask, ownerReplies }]).drafts).toHaveLength(left)
  })

  it.each(['No ❌', 'No'])('keeps the root and its follow-up on a bare «%s» to either', (text) => {
    const root = msg(0, 'Ship on Monday?')
    const child = { ...msg(300, 'Or is Tuesday better?'), threadTs: root.ts }
    const early = [{ at: child.at - 30_000, root: root.ts, text }]
    expect(hqFoldDmBursts([{ ...root, ownerReplies: early }, child]).drafts).toEqual([child])
    const late = [{ at: child.at + 30_000, root: root.ts, text }]
    expect(hqFoldDmBursts([{ ...root, ownerReplies: late }, child]).drafts).toHaveLength(2)
  })

  it('a thanks in the thread does not hold back a plain refusal', () => {
    const root = msg(0, 'Ship on Monday?')
    const thanks = { ...msg(300, 'Thanks!'), threadTs: root.ts }
    const ownerReplies = [{ at: thanks.at + 30_000, root: root.ts, text: 'No' }]
    expect(hqFoldDmBursts([{ ...root, ownerReplies }, thanks]).drafts).toEqual([])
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
