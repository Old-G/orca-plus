import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { CompactAgentRow } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import DashboardAgentRow from '@/components/dashboard/DashboardAgentRow'
import type { DashboardAgentRow as AgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import type { HqPlusLogContext } from './HqPlusLog'
import { ChatCard } from './HqPlusChatCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const SESSION = '11111111-2222-4333-8444-555555555555'
const AT = new Date().setHours(17, 43, 0, 0)
const SUMMARY =
  '**LEAD · Checkout without extra steps** · 17:20 Going: 5 of 8 tasks. Refunds merged, checks green. Next: the stock release on cancel, then the staging run. Waiting on Ann: the wording of the receipt.'
const NEWER = 'Should the staging run wait for Ann, or go tonight with the old receipt?'

function stubLead(newer: LeadSummary['newer']): void {
  const snapshot = new Map<string, AgentSessionStatusSummary>([
    [
      SESSION,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cards read only these fields.
      {
        sessionId: SESSION,
        leadSummary: { itemId: 'summary', text: SUMMARY, ...(newer ? { newer } : {}) }
      } as AgentSessionStatusSummary
    ]
  ])
  Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
    activate: () => () => {},
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    subscribeSession: () => () => {}
  })
}

const item: Extract<HqPlusLogItem, { kind: 'line' }> = {
  kind: 'line',
  id: 'lead-turn',
  at: AT,
  project: 'store',
  address: 'chat/lead-checkout',
  sessionId: SESSION,
  title: NEWER,
  body: NEWER
} as Extract<HqPlusLogItem, { kind: 'line' }>

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card calls only these.
const context = (open: boolean): HqPlusLogContext =>
  ({
    hqPath: null,
    isExpanded: () => open,
    setExpanded: () => {},
    chatStatus: () => ({ label: 'DONE', tone: 'done' }),
    chatWaitsOn: () => null,
    closeChat: () => null,
    chatOf: () => null,
    openPane: () => null,
    isOpenChat: () => false,
    isNew: () => false,
    selectedId: null,
    onScope: () => {},
    onChanged: () => {}
  }) as unknown as HqPlusLogContext

function card(open: boolean, shown = item) {
  return (
    <div className="hq-plus p-4">
      <ChatCard
        item={shown}
        badges={[{ label: 'CHAT', tone: 'chat' }]}
        tile={null}
        flash={false}
        openChat={() => {}}
        ctx={context(open)}
        bare
      />
    </div>
  )
}

const row: AgentRow = {
  paneKey: chatPaneKey(SESSION),
  entry: {
    state: 'done',
    prompt: 'LEAD · Checkout',
    updatedAt: AT,
    stateStartedAt: AT,
    stateHistory: [],
    paneKey: chatPaneKey(SESSION),
    lastAssistantMessage: NEWER
  },
  tab: {
    id: 'lead-tab',
    ptyId: null,
    worktreeId: 'store',
    title: 'LEAD · Checkout',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  },
  agentType: 'claude',
  state: 'done',
  startedAt: AT
}

function rows() {
  const plain = {
    ...row,
    paneKey: 'plain-tab:1',
    entry: { ...row.entry, paneKey: 'plain-tab:1', prompt: 'W · Refund button' }
  }
  return (
    <div className="space-y-3 bg-worktree-sidebar p-2 text-foreground">
      <div>
        {[row, plain].map((agent) => (
          <CompactAgentRow
            key={agent.paneKey}
            agent={agent}
            now={AT + 60_000}
            onActivate={() => {}}
          />
        ))}
      </div>
      <div className="pl-2">
        {[row, plain].map((agent) => (
          <DashboardAgentRow
            key={agent.paneKey}
            agent={agent}
            now={AT + 60_000}
            onDismiss={() => {}}
            onActivate={() => {}}
          />
        ))}
      </div>
    </div>
  )
}

const newer = { text: NEWER, at: AT }

export const folded = defineFixture({
  width: 640,
  setup: () => stubLead(newer),
  render: () => card(false)
})
export const open = defineFixture({
  width: 640,
  setup: () => stubLead(newer),
  render: () => card(true)
})
export const chatList = defineFixture({
  width: 340,
  setup: () => stubLead(newer),
  render: () => rows()
})
export const reported = defineFixture({
  width: 640,
  setup: () => stubLead(newer),
  render: () =>
    card(false, { ...item, body: 'Refunds merged. Waiting on: Ann, the receipt.', reported: true })
})
