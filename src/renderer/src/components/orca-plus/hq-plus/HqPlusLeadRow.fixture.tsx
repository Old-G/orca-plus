import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import type { HqChatItem } from '../hq/hq-chat-list'
import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import { hqPlusWorkView, type HqPlusWorkModel } from './hq-plus-work-view'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const AT = new Date().setHours(18, 50, 0, 0)
const STATUS =
  '**LEAD · Checkout without extra steps** · 18:38\n\nRefunds are live since 18:36, please try one on the staging shop: open an order, press Refund and choose the old card.\n\n- **Checked.** The new build is up, stock and mail answer, every nightly job is in place.\n- **Not checked.** A real phone: the refund screen was opened only in a browser.\n- **Earlier release.** No failures and no slow pages in 26 minutes, which is too short to judge, so the test runs another hour.\n\nNext summary at 19:45.'
const NEWER =
  'That is the same load test, nothing new for you. Keep open: the load test, alarm at 19:39.'
const PROJECTS = [
  ['store', '#7c5cff'],
  ['billing', '#e0762f'],
  ['support', '#2f9e68']
] as const

function chat(id: string, project: number, reply: string, group = 'quiet'): HqChatItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only these.
  return {
    key: id,
    kind: 'chat',
    group,
    repoId: PROJECTS[project][0],
    projectName: PROJECTS[project][0],
    tab: { contentType: 'agent-session', entityId: id, label: id, customLabel: id },
    card: { lastAgentMessage: reply, askSummary: null },
    sortAt: AT,
    placedAt: 0,
    unseen: false
  } as unknown as HqChatItem
}

const LEADS = [0, 0, 1, 1, 2, 2].map((project, index) =>
  chat(
    `Checkout step ${index + 1}`,
    project,
    index % 3 === 0
      ? NEWER
      : index === 5
        ? 'Two of three done, the last one is in review.'
        : STATUS,
    index === 4 ? 'working' : 'quiet'
  )
)

const model = {
  needsYou: [],
  closedActiveToday: [],
  runs: LEADS.map((lead, index) => {
    const worker = chat(
      `Worker ${index + 1}: refund button`,
      PROJECTS.findIndex(([name]) => name === lead.repoId),
      'Pushed the fix, the checks are running now. !638',
      'working'
    )
    return {
      key: lead.key,
      lead,
      leadSession: null,
      hub: lead,
      rows: [
        { item: lead, depth: 0, children: index < 3 ? 1 : 0 },
        ...(index < 3 ? [{ item: worker, depth: 1, children: 0 }] : [])
      ],
      counts: { chats: 1, projects: 1, working: 0, needsYou: 0 }
    }
  })
} as unknown as HqPlusWorkModel

const colorOf = (item: HqChatItem): string =>
  PROJECTS.find(([name]) => name === item.repoId)?.[1] ?? ''

const wait = (who: string | null, title: string) =>
  ({ who, title }) as ReturnType<HqPlusWorkActions['waitOf']>

const actions: HqPlusWorkActions = {
  now: AT + 14 * 60_000,
  picked: null,
  onOpen: () => {},
  onOpenClosed: () => {},
  slugOf: (item) => item.repoId,
  colorOf,
  tileOf: (item) => ({ letters: item.repoId.slice(0, 2).toUpperCase(), color: colorOf(item) }),
  colorOfProject: () => null,
  nameOf: () => null,
  launch: () => null,
  waitOf: (item) =>
    item === LEADS[1]
      ? wait('Ann', 'the wording of the receipt')
      : item === LEADS[3]
        ? wait(null, 'the load test, alarm at 19:39')
        : null
}

function stubFeed(): void {
  const snapshot = new Map(
    LEADS.filter((_, index) => index % 3 === 0).map((lead) => [
      lead.key,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only these.
      {
        sessionId: lead.key,
        leadSummary: { itemId: 'summary', text: STATUS, newer: { text: NEWER, at: AT } }
      } as AgentSessionStatusSummary
    ])
  )
  Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
    activate: () => () => {},
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    subscribeSession: () => () => {}
  })
}

const board = (width: number) =>
  defineFixture({
    width,
    setup: stubFeed,
    render: () => (
      <div
        className="hq-plus"
        style={{ position: 'static', height: 'auto', maxHeight: 'none', overflow: 'visible' }}
      >
        <div className="hqw-board" style={{ padding: 8 }}>
          <HqPlusWork model={model} actions={actions} />
        </div>
      </div>
    )
  })

const CLOSED: HqLiveSession[] = Array.from({ length: 34 }, (_, index) => ({
  sessionId: `closed-${index}`,
  role: null,
  address: null,
  project: PROJECTS[index % PROJECTS.length][0],
  workspace: 'acme',
  worktreeId: null,
  name: index % 3 ? `W · T${index} · Refund button, step ${index}` : `Question ${index} from Ann`,
  state: 'closed',
  midTurn: false,
  lastActivityAt: AT - index * 9 * 60_000,
  contextPct: null,
  ownerAt: null,
  onScreen: false,
  tabOpen: false
}))

const DID = [
  'Refunds are live: the button is on the order page and three test refunds came back.',
  'The receipt is ready but not merged: the wording of the last line is still open, so the branch stays a draft until Ann picks one of the two texts.',
  null,
  'Moved the stock check to the night job.'
]

/** T21: the day's closed chats; every third one has no links, every fourth one said nothing. */
export const closed = defineFixture({
  width: 760,
  setup: () => {
    const runtime = window.api.runtime
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: (request: Parameters<typeof runtime.call>[0]) =>
        request.method === 'hq.closedDid'
          ? Promise.resolve({
              id: 'closed-did',
              ok: true,
              result: {
                did: Object.fromEntries(
                  CLOSED.flatMap(({ sessionId }, index) => {
                    const did = DID[index % DID.length]
                    return did ? [[sessionId, did]] : []
                  })
                )
              },
              _meta: { runtimeId: 'fixture' }
            })
          : runtime.call(request)
    })
  },
  render: () => (
    <div
      className="hq-plus"
      style={{ position: 'static', height: 'auto', maxHeight: 'none', overflow: 'visible' }}
    >
      <div className="hqw-board" style={{ padding: 8 }}>
        <HqPlusWork
          model={hqPlusWorkView({
            tree: [],
            links: {
              links: CLOSED.filter((_, index) => index % 3).map(({ sessionId }, at) => ({
                sessionId,
                parentSessionId: 'lead',
                via: 'launch',
                at
              })),
              continues: []
            },
            sessions: CLOSED,
            since: AT - 24 * 60 * 60_000
          })}
          actions={actions}
        />
      </div>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('.hqw-closed-h')?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const wide = board(980)
export const middle = board(600)
export const narrow = board(440)
