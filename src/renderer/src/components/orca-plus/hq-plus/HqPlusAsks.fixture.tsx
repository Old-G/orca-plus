import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import type { HqChatItem } from '../hq/hq-chat-list'
import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'
import { setHqAskRing } from './hq-ask-ring'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const NOW = Date.now()
const MINUTE = 60_000
const COLORS: Record<string, string> = { store: '#7c5cff', billing: '#e0762f', support: '#2f9e68' }

/** name, project, his message, asked, answered, read (minutes ago; null: not yet), then its state. */
type Told = [string, string, string, number, number | null, number | null, HqOwnerAskSeen['state']?]
const TOLD: Told[] = [
  ['Refund button', 'store', 'Does the refund reach an old card?', 26, 22, 4],
  ['Checkout without extra steps', 'store', 'Show me how the last step looks now', 24, 9, null],
  ['Invoice numbers', 'billing', 'Why are there two invoices for one order?', 21, 17, null],
  ['Answers about delivery', 'support', 'Take the wording Ann sent and use it', 15, null, null],
  ['Nightly report', 'billing', 'Run it again for Monday', 12, 8, null, 'stopped'],
  ['Search by phone number', 'support', 'Is it live?', 6, 2, null],
  ['Search by phone number', 'support', 'And in the app too?', 5, 2, null],
  ['Stock sync', 'store', 'Check tomorrow morning and tell me', 1, null, null]
]
const ASKS: HqOwnerAskSeen[] = TOLD.map(([name, , text, asked, answered, read, state], index) => ({
  askId: `ask-${index}`,
  sessionId: name,
  askedAt: NOW - asked * MINUTE,
  text,
  state: state ?? (answered === null ? 'waiting' : 'answered'),
  answeredAt: answered === null ? null : NOW - answered * MINUTE,
  itemId: `item-${index}`,
  answerItemId: answered === null ? null : `answer-${index}`,
  seenAt: read === null ? null : NOW - read * MINUTE
}))

const CHATS = new Map(
  TOLD.map(([name, project]) => [
    name,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these.
    {
      key: name,
      kind: 'chat',
      group: 'quiet',
      repoId: project,
      projectName: project,
      tab: { contentType: 'agent-session', entityId: name, label: name, customLabel: name },
      card: { lastAgentMessage: 'Done.', askSummary: null },
      sortAt: NOW - 5 * MINUTE,
      placedAt: 0,
      unseen: false
    } as unknown as HqChatItem
  ])
)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tree reads only these.
const model = {
  needsYou: [],
  closedActiveToday: [],
  runs: [],
  loose: [...CHATS.values()].toReversed().map((item) => ({ item, depth: 0, children: 0 }))
} as unknown as HqPlusWorkModel

const actions: HqPlusWorkActions = {
  now: NOW,
  picked: 'Refund button',
  onOpen: () => {},
  onOpenClosed: () => {},
  slugOf: (item) => item.repoId,
  colorOf: (item) => COLORS[item.repoId] ?? null,
  tileOf: (item) => ({
    letters: item.repoId.slice(0, 2).toUpperCase(),
    color: COLORS[item.repoId] ?? null
  }),
  colorOfProject: (project) => COLORS[project ?? ''] ?? null,
  nameOf: () => null,
  launch: () => null,
  waitOf: () => null
}

const strip = (width: number, ring: boolean) =>
  defineFixture({
    width,
    setup: () => {
      setHqAskRing(ring)
      Object.assign(window.api.runtime, {
        call: async () => ({ ok: true, result: { asks: ASKS } })
      })
    },
    render: () => (
      <div
        className="hq-plus"
        style={{ position: 'static', height: 'auto', maxHeight: 'none', overflow: 'visible' }}
      >
        <div className="hqw-board" style={{ padding: 8 }}>
          <HqPlusWork
            model={model}
            actions={actions}
            asks={{
              chatOf: (id) => ({ item: CHATS.get(id) ?? null, name: id, project: null }),
              open: () => {}
            }}
          />
        </div>
      </div>
    )
  })

export const plain = strip(720, false)
export const outlined = strip(720, true)
export const narrow = strip(400, true)
