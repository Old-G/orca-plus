import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'
import {
  HQ_WAITING_REPLY_ACTION,
  HQ_WAITING_REPLY_KIND,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { HQ_SLACK_REQUEST_BELL_KIND } from '../../../../../shared/hq-slack-request-bell'
import { handoffBellItem } from '../../../../../shared/pulse-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusCardView } from './HqPlusCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'

const AT = 1800000000000
const SLACK = 'https://acme.slack.com/archives/C1/p1800000000000100'

const bell = (over: Partial<PulseInboxItem>): PulseInboxItem => ({
  id: 'bell-1',
  kind: 'agent-turn',
  title: 'Turn finished',
  body: null,
  urgency: 'normal',
  refKind: null,
  refId: null,
  actions: [],
  dedupeKey: null,
  createdAt: AT,
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...over
})

function feedCard(over: Partial<HqPlusCard>): HqPlusCard {
  return {
    kind: 'card',
    id: 'card-1',
    at: AT,
    room: 'work',
    project: 'store',
    address: 'store/lead',
    sessionId: 'chat-1',
    type: 'move',
    title: 'Which price goes on the page?',
    body: 'Two prices are saved for the kit.\n\nWhich price goes on the page?',
    open: true,
    done: null,
    job: null,
    inbox: null,
    report: null,
    entry: null,
    ...over
  }
}

const answered: HqWaitingReplyRef = {
  waitingId: 'w-1',
  sessionId: 'chat-1',
  worktreeId: 'wt-1',
  project: 'store',
  question: 'The old price or the new one?',
  askedAt: AT - 3_600_000,
  asked: 'Ann, the old price or the new one?',
  author: 'Ann',
  replyTs: '1799999000.000100',
  reply: 'The new one.\n\n- from Monday\n- in **both** shops',
  link: SLACK
}

const report = {
  ask: 'Which price goes on the page?',
  options: ['The old one', 'The new one'],
  waitingOn: null
}

/** Every card that waits for the owner, but a held message: that one has a card of its own. */
export const feedCards = {
  question: feedCard({
    report: { ...report, found: 'Two prices', done: 'Checked both', next: 'Waits', learned: null },
    entry: {
      id: 'entry-1',
      status: 'open',
      links: [{ url: SLACK }]
    } as unknown as HqPlusCard['entry']
  }),
  turn: feedCard({ inbox: bell({}) }),
  noAddress: feedCard({ address: null, inbox: bell({}) }),
  job: feedCard({
    job: 'fail-digest',
    address: null,
    sessionId: null,
    title: 'fail-digest: two runs failed',
    entry: { id: 'entry-2', status: 'open', links: [] } as unknown as HqPlusCard['entry']
  }),
  answer: feedCard({
    type: 'reply',
    title: 'Ann answered',
    body: 'Ann: The new one.\nThe old price or the new one?\nThe chat is closed',
    inbox: bell({
      kind: HQ_WAITING_REPLY_KIND,
      refId: JSON.stringify(answered),
      actions: [
        { id: HQ_WAITING_REPLY_ACTION.deliver, label: 'Pass to chat' },
        { id: HQ_WAITING_REPLY_ACTION.open, label: 'Open chat' },
        { id: HQ_WAITING_REPLY_ACTION.skip, label: 'Skip' }
      ]
    })
  }),
  request: feedCard({
    type: 'bell',
    title: 'Bob: can you check the import?',
    body: 'Bob: can you check the import? It stops at row 40.',
    address: null,
    sessionId: null,
    inbox: bell({
      kind: HQ_SLACK_REQUEST_BELL_KIND,
      refId: JSON.stringify({ id: 'r-1', kind: 'do', link: SLACK }),
      actions: [
        { id: 'slack-do', label: 'Do it' },
        { id: 'slack-answer', label: 'Just reply' }
      ]
    })
  }),
  handoff: feedCard({
    type: 'bell',
    title: 'Handoff ready',
    body: 'The chat is full; a new one can go on.',
    inbox: bell(
      handoffBellItem({
        id: 'offer-1',
        worktreeTitle: 'store / Lead',
        branch: 'main',
        tabId: 'structured-agent-session-chat-1'
      } as unknown as Parameters<typeof handoffBellItem>[0]) as unknown as Partial<PulseInboxItem>
    )
  }),
  wait: feedCard({
    type: 'wait',
    title: 'Renew the domain',
    body: 'It ends on Friday.',
    entry: {
      id: 'entry-3',
      status: 'open',
      refKind: 'waiting',
      refId: 'w-2',
      links: [{ url: SLACK }]
    } as unknown as HqPlusCard['entry']
  }),
  report: feedCard({
    type: 'report',
    title: 'Day review 2026-12-24',
    body: 'Day review is ready',
    address: null,
    sessionId: null,
    inbox: bell({ kind: 'hq-report', refId: 'daily/2026-12-24.md' })
  }),
  codex: feedCard({
    type: 'report',
    title: 'Codex review 2026-12-24',
    body: 'Codex review is ready',
    address: null,
    sessionId: null,
    inbox: bell({ kind: 'hq-report', refId: 'updates/codex-review-2026-12-24.md' })
  })
} satisfies Record<string, HqPlusCard>

export function macFeedCard(card: HqPlusCard, expanded = true): React.JSX.Element {
  return (
    <HqPlusCardView
      card={card}
      look={hqPlusLook(card)}
      flash={false}
      hqPath="/Users/me/HQ"
      hqWorktreeId="wt-hq"
      when="12:00"
      threadLabel={card.address}
      onThread={() => {}}
      chat={card.sessionId ? { item: null, name: 'Store lead' } : null}
      onOpenChat={card.sessionId ? () => {} : null}
      onOpenLink={() => {}}
      onOpenReport={() => {}}
      onNotNow={() => {}}
      onChanged={() => {}}
      expanded={expanded}
      onExpand={() => {}}
      onToWork={null}
    />
  )
}

export const open = defineFixture({
  width: 420,
  render: () => (
    <div className="hq-plus hqp-root bg-background p-3 text-foreground">
      {Object.entries(feedCards).map(([name, card]) => (
        <div key={name}>{macFeedCard(card)}</div>
      ))}
      {macFeedCard(feedCards.request, false)}
    </div>
  )
})
