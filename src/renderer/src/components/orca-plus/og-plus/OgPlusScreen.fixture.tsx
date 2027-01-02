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
const catalog = {
  repos: ['Магазин', 'Склад'].map((id) => ({ id, displayName: id, path: `/example/${id}` })),
  spaces: [],
  room: null,
  pages: []
}
const workTitles = [
  'Сверить остатки',
  'Проверить возвраты',
  'Уточнить срок доставки',
  'Обновить каталог',
  'Подготовить отчёт',
  'Проверить скидки',
  'Проверить резерв',
  'Сверить накладные'
]
const stages = ['works', 'checking', 'doing', 'checking', 'plan', null, 'doing', 'works']
const workFacts = {
  works: workTitles.map((title, i) => ({
    key: String(i),
    title,
    planPath: '',
    state: 'going',
    stateWhy: '',
    chats: [],
    leads: [],
    tasks: [
      {
        id: 'T1',
        task: title,
        project: i >= 6 ? 'Склад' : 'Магазин',
        sessionId: null,
        status: i === 5 ? 'Собрать список акций' : '',
        done: i === 7
      }
    ]
  })),
  tasks: stages.flatMap((stage, i) => {
    if (!stage) {
      return []
    }
    const work = String(i)
    const report = i === 0 || i === 7 ? 'summary' : null
    const current = {
      id: i + 1,
      stage,
      work,
      task: 'T1',
      by: 'agent',
      sessionId: null,
      at: Date.now() - i * 1000,
      partial: i === 1 ? 'Сравнить возвраты за два дня' : null,
      evidence:
        i === 0 ? 'Все 42 строки совпали с выгрузкой' : i === 7 ? 'Все накладные найдены' : null,
      note: i === 3 ? 'Сверить новые цены с прайсом' : null,
      report,
      ask: null
    }
    return [{ work, task: 'T1', current, stages: [current], report, ask: null }]
  })
}
const projectShell = {
  ...shell,
  setup: () => {
    shell.setup()
    Object.assign(window.api.runtime, { call: async () => ({ ok: true, result: workFacts }) })
  },
  width: 1220,
  render: () => example(true)
}
const example = (showWork = false) => (
  <>
    <div className="flex items-center gap-3 p-2">
      <strong>Orca+</strong>
      <HqModeSwitch />
    </div>
    <div style={{ height: showWork ? 810 : 760 }}>
      <OgPage
        catalog={showWork ? catalog : undefined}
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
  ...projectShell,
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

async function workButton(frame: HTMLElement) {
  frame.querySelectorAll<HTMLButtonElement>('nav button')[1].click()
  for (let i = 0; i < 60; i++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const button = frame.querySelector<HTMLButtonElement>('.og-detail button[aria-expanded]')
    if (button) {
      return button
    }
  }
  throw new Error('Project work not ready')
}

export const expanded = defineFixture({
  ...projectShell,
  interact: async (frame) => {
    const button = await workButton(frame)
    button.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    frame.querySelector<HTMLElement>('.og-detail details')?.scrollIntoView({ block: 'end' })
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

export const withoutChat = defineFixture({
  ...projectShell,
  interact: async (frame) => {
    await workButton(frame)
    Array.from(frame.querySelectorAll<HTMLButtonElement>('.og-item'))
      .find((button) => button.textContent?.includes('Склад'))
      ?.click()
  }
})
export const workReadFailed = defineFixture({
  ...projectShell,
  setup: () => {
    shell.setup()
    Object.assign(window.api.runtime, {
      call: async () => ({ ok: false, error: { message: 'Unavailable' } })
    })
  },
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('nav button')[1].click()
  }
})
