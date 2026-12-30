import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { HeadquartersFeed } from './HeadquartersFeed'
import { Button } from '@/components/ui/button'
import { HeadquartersWorkBar } from '../../../../../shared/hq-plus-views/HeadquartersCheckpoint'
import { WorkCheckpoint } from './HeadquartersCheckpoint'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'

const card: HeadquartersCard = {
  workId: 'work',
  plan: 'checkout-validation',
  title: 'Order cancellation',
  room: 'work',
  project: 'Store',
  revision: 4,
  lead: 'chat',
  worktreeId: null,
  address: 'store/checkout',
  members: ['chat'],
  state: 'going',
  closed: true,
  review: false,
  goal: 'Release reserved stock on cancellation',
  origin: 'lead',
  at: 1800000000000,
  next: 'T2 · Verify the reservation on staging',
  decision: 'Check with QA before release',
  total: 3,
  finished: 1,
  decisions: [],
  questions: [
    {
      id: 'q',
      title: 'Does cancel release the stock?',
      source: 'Slack',
      open: true,
      pending: true,
      answers: [
        { id: 'first', at: 1799999900000, text: 'No duplicates on retry.', correction: false },
        { id: 'second', at: 1800000000000, text: 'Inventory is still reserved.', correction: true }
      ]
    }
  ]
}
export const morning = defineFixture({
  width: 1160,
  render: () => (
    <div className="flex h-[560px] bg-background text-foreground">
      <HeadquartersFeed
        cards={[
          card,
          {
            ...card,
            workId: 'docs',
            project: 'Help',
            title: 'Refresh the release guide',
            closed: false,
            questions: [],
            next: 'T3 · Verify links',
            finished: 2
          }
        ]}
        current="work"
        notice={null}
        collapsed={false}
        drafts={new Map()}
        onPick={() => {}}
      />
      <div className="w-1/2 border-l">
        <WorkCheckpoint card={card} />
      </div>
    </div>
  )
})

const eventCard: HeadquartersCard = {
  ...card,
  plan: 'exhibition',
  address: null,
  closed: false,
  room: 'галерея',
  project: 'Каталог',
  title: 'Подготовка печатной версии',
  goal: 'Открыть коллекцию к выставке',
  next: 'Согласовать тираж',
  decision: '',
  questions: []
}

const exhibition: HeadquartersCard[] = [
  {
    ...eventCard,
    questions: [
      {
        id: 'edition',
        title: 'Печатать 120 экземпляров?',
        source: 'Slack',
        waitingOn: 'Ян',
        open: true,
        pending: true,
        answers: [{ id: 'reply', text: 'В зале ждут 150 гостей.', at: card.at, correction: false }]
      }
    ]
  },
  {
    ...eventCard,
    project: 'Каталог',
    room: 'архив',
    workId: 'labels',
    lead: 'archive',
    members: ['archive'],
    title: 'Оцифровка карточек',
    goal: 'Открыть коллекцию к выставке',
    next: 'Проверить даты',
    questions: [],
    decisions: [
      {
        source: 'Plan',
        title:
          'До проверки образцов № 14 и № 18 не менять подписи в новом каталоге. Оставить дату открытия прежней?',
        id: 'question'
      }
    ]
  },
  ...[
    ['Каталог', 'Подписи к иллюстрациям'],
    ['Освещение', 'Монтаж подсветки'],
    ['Сувениры', 'Доставка упаковки'],
    ['Аудиогид', 'Сведение дорожек'],
    ['Касса', 'Проверка билетов'],
    ['Печать', 'Печать приглашений'],
    ['Афиша', 'Вычитка программы']
  ].map(([project, title], index): HeadquartersCard => ({
    ...eventCard,
    project,
    workId: project,
    title,
    lead: index === 1 ? null : project,
    review: index === 1,
    members: index === 1 ? [] : [project],
    state: index === 2 ? 'waiting' : index === 3 ? 'done' : 'going',
    finished: index === 3 ? 3 : 1,
    next: index === 3 ? '' : 'Сверить пробные образцы'
  }))
]

function preview(cards: HeadquartersCard[], collapsed: boolean) {
  return (
    <div className="flex h-[760px] bg-background text-foreground">
      <HeadquartersFeed
        cards={cards}
        current={cards.at(-1)?.workId ?? null}
        notice={null}
        collapsed={collapsed}
        drafts={new Map([['archive', 'Проверю образцы']])}
        onPick={() => {}}
      />
    </div>
  )
}

export const projects = defineFixture({ width: 1440, render: () => preview(exhibition, false) })
export const narrow = defineFixture({ width: 460, render: () => preview(exhibition, true) })

/** As on the Mac: the feed inside HQ+'s own root, whose button and input rules reach it. */
const inHqPlus = (width: number, collapsed: boolean) =>
  defineFixture({
    width,
    render: () => (
      <div className="hq-plus" style={{ display: 'block', height: 'auto' }}>
        {preview(exhibition, collapsed)}
      </div>
    )
  })
export const hqPlus = inHqPlus(1160, false)
export const hqPlusPhone = inHqPlus(390, true)
export const phone = defineFixture({ width: 390, render: () => preview(exhibition, true) })
export const empty = defineFixture({ width: 640, render: () => preview([], false) })

const minutesAgo = (n: number) => Date.now() - n * 60_000
const row = (
  workId: string,
  title: string,
  age: number,
  more: Partial<HeadquartersCard>
): HeadquartersCard => ({
  ...card,
  workId,
  title,
  plan: workId,
  lead: workId,
  members: [workId],
  address: `store/${workId}`,
  at: minutesAgo(age),
  closed: false,
  questions: [],
  ...more
})
const ask = (id: string, title: string, more: Partial<HeadquartersCard['questions'][number]>) => ({
  id,
  title,
  source: 'Slack',
  open: true,
  pending: true,
  answers: [],
  ...more
})
const result = (
  phase: NonNullable<HeadquartersCard['result']>['phase'],
  age: number,
  stale = false
): NonNullable<HeadquartersCard['result']> => ({
  version: 1,
  attempt: 1,
  phase,
  scope: '',
  evidence: '',
  reason: '',
  at: minutesAgo(age),
  lead: 'lead',
  stale,
  token: ''
})

/** Every status, every kind of ask and every quiet word at once. */
const everyState: HeadquartersCard[] = [
  row('answer', 'Refund wording', 3, {
    chatOpen: true,
    questions: [
      ask('a', 'Is the refund text final?', {
        waitingOn: 'Ann',
        answers: [{ id: 'r', at: minutesAgo(3), text: 'Yes, ship it.', correction: false }]
      })
    ]
  }),
  row('decision', 'Checkout copy', 65, {
    chatOpen: true,
    decisions: [{ id: 'd', source: 'Plan', title: 'Keep the old button for a week?' }]
  }),
  row('changed', 'Release notes', 60 * 26, {
    chatOpen: true,
    result: result('verified', 9000, true)
  }),
  row('chat', 'W · T4 · Load test. Check it twice', 60 * 24 * 20, {
    origin: 'Chat',
    chatOpen: true,
    decisions: [{ id: 'chat', source: 'Chat', title: 'Review the lead chat' }]
  }),
  row('later', 'Old question', 90, { questions: [ask('l', 'Still needed?', {})] }),
  row('person', 'Print the labels', 8, {
    questions: [ask('p', 'Which paper?', { pending: false, waitingOn: 'Bob' })]
  }),
  row('waiting', 'Courier contract', 9, { state: 'waiting', next: '' }),
  row('unled', 'Rates table', 10, { review: true, lead: null }),
  row('reported', 'Receipts', 11, { result: result('reported', 11) }),
  row('verified', 'Stock sync', 12, {
    state: 'done',
    result: result('verified', 12)
  }),
  row('declined', 'Dark receipts', 13, {
    state: 'done',
    result: result('declined', 13)
  }),
  row('closed', 'Tax report', 14, { state: 'done', finished: 3 }),
  row('finished', 'Fix the footer', 15, { state: 'done', plan: null, total: 0 }),
  row('dormant', 'Gift cards', 16, { state: 'dormant' }),
  row('open', 'A quick question', 17, {
    workId: 'chat:open',
    state: 'idle',
    plan: null,
    origin: 'Chat',
    next: 'Open chat'
  }),
  row('lead', 'LEAD · Autumn release', 18, {
    workId: 'chat:lead',
    plan: null,
    origin: 'Chat',
    next: 'Project lead'
  }),
  row('updates', 'Search page', 19, {
    sources: [
      {
        provider: 'slack',
        place: '#store',
        thread: 's',
        count: 4,
        last: minutesAgo(19),
        lastMessage: null,
        event: null,
        reaction: null
      }
    ]
  }),
  row('ended', 'Closed by hand', 20, {
    stopped: { text: 'Two of three are done.', at: minutesAgo(20), closed: false }
  }),
  row('nowhere', 'No home yet', 21, { project: null, room: null })
]

const states = (width: number, current: string, cards = everyState) =>
  defineFixture({
    width,
    render: () => (
      <div className="hq-plus" style={{ display: 'block', height: 'auto' }}>
        <div className="flex h-[1500px] bg-background text-foreground">
          <HeadquartersFeed
            cards={cards}
            current={current}
            notice={null}
            collapsed={width < 600}
            drafts={new Map([['updates', 'Ask Ann']])}
            onPick={() => {}}
          />
        </div>
      </div>
    )
  })
export const everyWork = states(1160, 'answer')
export const everyWorkPhone = states(
  390,
  'chat',
  everyState.filter((work) => work.workId !== 'decision')
)
export const failed = defineFixture({
  width: 640,
  render: () => (
    <div className="flex h-[300px] bg-background text-foreground">
      <HeadquartersFeed
        cards={[]}
        current={null}
        notice="The board could not be read."
        retry={() => {}}
        collapsed
        drafts={new Map()}
        onPick={() => {}}
      />
    </div>
  )
})

/** Custom build (feed-subagents): one working, five with one that asks, and a chat without any. */
const withSubagents = (width: number, shown: boolean) =>
  defineFixture({
    width,
    render: () => (
      <div className="hq-plus" style={{ display: 'block', height: 'auto' }}>
        <div className="flex h-[540px] bg-background text-foreground">
          <HeadquartersFeed
            cards={[
              row('release', 'Autumn release', 2, { chatOpen: true, next: 'Collecting reports' }),
              row('search', 'Search page', 5, { chatOpen: true, project: 'Site' }),
              row('footer', 'Fix the footer', 9, { chatOpen: true, project: 'Help' })
            ]}
            current={null}
            notice={null}
            collapsed
            drafts={new Map()}
            subagents={
              shown
                ? {
                    bySession: new Map([
                      [
                        'release',
                        ['Read the logs', 'Measure', 'Draft', 'Check', 'Tests'].map((name, at) => ({
                          id: name,
                          session: 'release',
                          name: at
                            ? name
                            : 'Read the logs of the last three releases and list errors',
                          state: at === 3 ? ('needs' as const) : ('going' as const),
                          startedAt: minutesAgo(at * 4 + 1)
                        }))
                      ],
                      [
                        'search',
                        [
                          {
                            id: 'q',
                            session: 'search',
                            name: 'Compare the queries',
                            state: 'going' as const,
                            startedAt: minutesAgo(75)
                          }
                        ]
                      ]
                    ]),
                    onOpen: () => {}
                  }
                : undefined
            }
            onPick={() => {}}
          />
        </div>
      </div>
    )
  })
export const subagentsBefore = withSubagents(1160, false)
export const subagents = withSubagents(1160, true)
export const subagentsNarrow = withSubagents(390, true)

const ended: HeadquartersCard = {
  ...eventCard,
  plan: null,
  origin: 'Chat',
  goal: '',
  next: '',
  state: 'idle',
  finished: 0,
  total: 0,
  workId: 'chat:labels',
  lead: 'labels',
  members: ['labels'],
  title: 'Подписи к иллюстрациям',
  closed: true,
  stopped: {
    text: 'Подписи к 14 иллюстрациям готовы и отправлены в вёрстку.\nОсталось: дождаться пробного оттиска.',
    at: card.at,
    closed: true
  }
}

export const stopped = defineFixture({
  width: 1160,
  render: () => (
    <div className="flex h-[560px] bg-background text-foreground">
      <HeadquartersFeed
        cards={[
          ended,
          {
            ...ended,
            project: 'Касса',
            workId: 'chat:tickets',
            title: 'Проверка билетов',
            stopped: { text: 'Все билеты сошлись с отчётом кассы.', at: card.at, closed: false }
          },
          ...exhibition.slice(0, 1)
        ]}
        current="chat:labels"
        notice={null}
        collapsed={false}
        drafts={new Map()}
        onPick={() => {}}
      />
      <div className="w-1/2 border-l">
        <WorkCheckpoint card={ended} />
      </div>
    </div>
  )
})

/** An open work in the Mac's narrow window: what the phone's page is held against. */
export const workPage = defineFixture({
  width: 390,
  render: () => (
    <div className="hq-plus" style={{ display: 'block', height: 'auto' }}>
      <div className="bg-background text-foreground">
        <HeadquartersWorkBar title={card.title}>
          <Button variant="ghost" size="sm">
            Close
          </Button>
        </HeadquartersWorkBar>
        <WorkCheckpoint
          card={{
            ...card,
            stopped: { text: 'Every ticket matches the till.', at: card.at, closed: true },
            decisions: [{ id: 'date', source: 'Plan', title: 'Keep the opening date?' }]
          }}
        />
      </div>
    </div>
  )
})
