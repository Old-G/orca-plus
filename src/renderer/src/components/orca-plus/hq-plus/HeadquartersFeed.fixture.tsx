import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { HeadquartersFeed } from './HeadquartersFeed'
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
