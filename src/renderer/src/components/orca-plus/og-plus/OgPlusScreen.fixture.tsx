import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqModeSwitch } from '../hq/HqModeSwitch'
import { buildHqChatList } from '../hq/hq-chat-list'
import { ogRows } from './og-plus-data'
import { OgPage } from './OgPlusScreen'

const examples = [
  [
    'Сверка остатков',
    'Решить, включать ли две позиции без движения',
    'Сверь остатки за вчера.',
    'Нашёл 42 строки. Включить две позиции без движения?'
  ],
  ['Отчёт по складам', 'Сопоставить коды складов'],
  ['Правила возврата', 'Проверить сроки для заказов с доставкой'],
  ['Сводка по заказам', 'Обновить отчёт за неделю'],
  ['Остатки по регионам', 'Проверить пустые строки'],
  ['Срок доставки', 'Согласовать интервал доставки'],
  ['Шаблоны ответа', 'Собрать примеры ответов'],
  [
    'Проверка выгрузки',
    'Сверить число строк',
    'Проверь выгрузку за вчера.',
    'В выгрузке 42 строки.'
  ]
]
const workspaces = ['Магазин', 'Поддержка'].map((name) => ({
  repoId: name,
  repoName: name,
  worktreeId: name,
  worktreeName: name,
  executionHostId: 'local' as const,
  hostKind: 'local' as const,
  workspaceKind: 'worktree' as const
}))
const tabs = examples.map(([label], i) => ({
  id: String(i),
  entityId: String(i),
  groupId: 'main',
  worktreeId: workspaces[i === 6 ? 1 : 0].worktreeId,
  contentType: 'agent-session' as const,
  agentSessionAgent: 'codex' as const,
  label,
  customLabel: null,
  color: null,
  sortOrder: i,
  createdAt: 0
}))
const items = buildHqChatList(
  {
    workspaces,
    cards: tabs.map((tab, i): DashboardCard => ({
      ...workspaces[i === 6 ? 1 : 0],
      paneKey: tab.id,
      ptyId: null,
      agentType: 'codex',
      bucket: i === 0 ? 'attention' : 'working',
      dotState: i === 0 ? 'waiting' : 'working',
      tabId: tab.id,
      leafId: null,
      task: examples[i][1],
      askSummary: i === 0 ? examples[i][1] : undefined,
      lastUserMessage: examples[i][2],
      lastAgentMessage: examples[i][3],
      startedAt: 0,
      finishedAt: null,
      stateChangedAt: 0,
      unseen: false
    }))
  },
  tabs
)
const { chats, projects } = ogRows(
  {
    feed: {
      now: 1,
      sessions: [],
      inbox: [],
      entries: [
        {
          id: 'step',
          at: 1,
          workspace: 'shop',
          project: 'Магазин',
          address: null,
          sessionId: '7',
          personId: null,
          kind: 'chat.report',
          source: 'chat-report',
          title: 'Выгрузка готова',
          body: 'Done: Выгрузка готова\nNext: Сопоставить 42 строки с остатками на складе',
          needs: 'nobody',
          status: 'done',
          replyTo: null,
          refKind: 'session',
          refId: '7',
          links: [],
          dedupeKey: null
        }
      ]
    },
    waits: [],
    people: [],
    stats: null,
    sessions: null,
    chatLinks: {
      links: [{ sessionId: '7', parentSessionId: '0', via: 'launch', at: 1 }],
      continues: []
    }
  },
  items,
  [],
  null,
  false
)
const router = [
  {
    project: 'Магазин',
    badge: 'Продолжить',
    id: 'route',
    at: 0,
    title: 'Период сверки',
    body: 'За вчера, 42 строки.',
    address: 'Магазин → Сверка остатков',
    why: 'Ответ в исходной ветке'
  }
]
const shell = {
  store: { activeView: 'og' as const },
  setup: () => {
    Object.assign(window.api, { pulseBell: { list: async () => [], onChanged: () => () => {} } })
  }
}
const example = () => (
  <>
    <div className="flex items-center gap-3 p-2">
      <strong>Orca+</strong>
      <HqModeSwitch />
    </div>
    <div style={{ height: 760 }}>
      <OgPage
        rows={{ chats, projects, router, decide: [], waiting: [], promises: [], history: [] }}
        status={[]}
        scope="Все комнаты"
        state="Пример"
        reload={() => {}}
      />
    </div>
  </>
)
export const feed = defineFixture({ ...shell, width: 1240, render: example })
export const project = defineFixture({
  width: 1024,
  ...shell,
  render: example,
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[1]?.click()
  }
})
export const narrow = defineFixture({
  width: 380,
  ...shell,
  render: example,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('.og-item')?.click()
  }
})

export const route = defineFixture({
  width: 1100,
  ...shell,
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
  ...shell,
  render: example,
  interact: async (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[1].click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const button = frame.querySelector<HTMLButtonElement>('.og-detail button:last-child')
    button?.click()
    button?.scrollIntoView({ block: 'end' })
  }
})

export const helper = defineFixture({
  ...shell,
  width: 1100,
  render: example,
  interact: async (frame) => {
    frame.querySelector('summary')?.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    frame.querySelector<HTMLButtonElement>('details button')?.click()
  }
})
