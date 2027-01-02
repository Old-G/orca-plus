import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqModeSwitch } from '../hq/HqModeSwitch'
import { OgPage } from './OgPlusScreen'

const chats = [
  'Сверка остатков',
  'Отчёт по складам',
  'Правила возврата',
  'Сводка по заказам',
  'Остатки по регионам',
  'Срок доставки',
  'Шаблоны ответа'
].map((title, i) => ({
  id: String(i),
  project: i === 6 ? 'Поддержка' : 'Магазин',
  title,
  at: 0,
  badge: i === 0 ? 'Нужен ответ' : 'В работе',
  body: 'Проверить период и число строк',
  address: `store / ${title}`
}))
const projects = [
  {
    ...chats[0],
    title: 'Магазин',
    id: 'магазин',
    address: null,
    counts: { Чаты: 6, Ждём: 0, Обещал: 0, Решить: 1 },
    related: chats.slice(0, 6),
    body: 'Чаты · 6',
    badge: 'Решить · 1'
  }
]
const router = [
  {
    ...chats[0],
    title: 'Период сверки',
    body: 'За вчера, 42 строки.',
    address: 'Магазин → Сверка остатков',
    why: 'Ответ в исходной ветке'
  }
]
const example = () => (
  <div style={{ height: 760 }}>
    <OgPage
      rows={{ chats, projects, router, decide: [], waiting: [], promises: [], history: [] }}
      status={[]}
      scope="Все комнаты"
      state="Пример"
      reload={() => {}}
    />
  </div>
)
export const feed = defineFixture({ width: 1240, render: example })
export const project = defineFixture({
  width: 1024,
  render: example,
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[1]?.click()
  }
})
export const narrow = defineFixture({
  width: 380,
  render: example,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('.og-item')?.click()
  }
})

export const route = defineFixture({
  width: 1100,
  render: example,
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[2]?.click()
  }
})
export const modes = defineFixture({
  width: 420,
  store: { activeView: 'terminal' },
  setup: () => {
    Object.assign(window.api, { pulseBell: { list: async () => [], onChanged: () => () => {} } })
  },
  render: () => <HqModeSwitch />,
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('button')[1].click()
  }
})

export const expanded = defineFixture({
  width: 1024,
  render: example,
  interact: async (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[1].click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const button = frame.querySelector<HTMLButtonElement>('.og-detail button:last-child')
    button?.click()
    button?.scrollIntoView({ block: 'end' })
  }
})
