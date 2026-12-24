// Custom build (board-on-phone): one stubbed room of chats, for the Mac's and the phone's board side by side.
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusTileFamilies } from '../../../../../shared/hq-plus-tile'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import type { PulseWaiting } from '../../../../../shared/pulse-types'
import type { HqPlusBoardFacts } from './hq-plus-board-model'

const MINUTE = 60_000
const PROJECTS = [
  ['store', 'Acme Store', '#7c5cff'],
  ['billing', 'Billing', '#e0762f'],
  ['support', 'Help desk', '#2f9e68'],
  ['notes', 'Notes', '#3b82c4'],
  ['lab', 'Lab', '#888888']
] as const

type Sample = {
  id: string
  project: string
  name: string
  group: HqChatItem['group']
  reply: string
  /** Minutes since the chat last spoke. */
  ago: number
  lead?: string
  isLead?: boolean
  ask?: string
}

const STATUS =
  '**LEAD · Checkout without extra steps** · 18:38\n\nRefunds are live since 18:36, please try one on the staging shop: open an order, press Refund and choose the old card.\n\n- **Checked.** The new build is up, stock and mail answer.\n- **Not checked.** A real phone.'

const SAMPLES: readonly Sample[] = [
  {
    id: 'store-lead',
    project: 'store',
    name: 'LEAD · Checkout without extra steps',
    group: 'working',
    reply: STATUS,
    ago: 4,
    isLead: true
  },
  {
    id: 'store-w1',
    project: 'store',
    name: 'W · T1 · Refund button on the order page',
    group: 'working',
    reply: 'Pushed the fix, the checks are running now. !638',
    ago: 1,
    lead: 'store-lead'
  },
  {
    id: 'store-w2',
    project: 'store',
    name: 'W · T2 · Receipt wording',
    group: 'quiet',
    reply: 'The text went to Ann. Keep open: the wording of the receipt from Ann.',
    ago: 95,
    lead: 'store-lead'
  },
  {
    id: 'store-w3',
    project: 'store',
    name: 'W · T3 · Load test',
    group: 'done',
    reply: 'DONE the load test held 400 orders a minute.',
    ago: 22,
    lead: 'store-lead'
  },
  {
    id: 'billing-lead',
    project: 'billing',
    name: 'LEAD · Invoices in two currencies',
    group: 'needs',
    reply: 'Two of three done. Which rate goes on the invoice: the order day or the payment day?',
    ago: 12,
    isLead: true,
    ask: 'Which rate goes on the invoice: the order day or the payment day?'
  },
  {
    id: 'billing-w1',
    project: 'billing',
    name: 'W · T1 · Rates table',
    group: 'quiet',
    reply: 'BLOCKED: the bank answers 403 to the new key.',
    ago: 180,
    lead: 'billing-lead'
  },
  {
    id: 'support-lead',
    project: 'support',
    name: 'LEAD · Faster first answer',
    group: 'quiet',
    reply: 'All four steps are live and checked.',
    ago: 60 * 26,
    isLead: true
  },
  {
    id: 'notes-chat',
    project: 'notes',
    name: 'Release notes for December',
    group: 'done',
    reply: 'The page is ready, 12 changes in it.',
    ago: 35
  },
  {
    id: 'lab-chat',
    project: 'lab',
    name: 'Try the new font',
    group: 'quiet',
    reply: 'Compared three fonts.',
    ago: 60 * 50
  }
]

const colorFor = (repoId: string): string | null =>
  PROJECTS.find(([slug]) => slug === repoId)?.[2] ?? null

/** The day's closed chats, more than Work shows at first; one without a name, project or workspace. */
export const hqPlusClosedSample = (now: number): HqLiveSession[] =>
  Array.from({ length: 23 }, (_, n) => ({
    sessionId: `closed-${n}`,
    worktreeId: n === 2 ? null : `wt-closed-${n}`,
    project: n === 2 ? null : PROJECTS[n % 4][0],
    workspace: 'acme',
    name: n === 2 ? null : `W · T${n + 10} · Closed task number ${n + 1} with a fairly long name`,
    state: 'closed',
    role: null,
    tabOpen: false,
    lastActivityAt: now - (n + 6) * 13 * MINUTE,
    closedAt: now - (n + 5) * 13 * MINUTE
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Work reads only these.
  })) as unknown as HqLiveSession[]

export function hqPlusBoardSample(now: number): {
  facts: HqPlusBoardFacts
  replies: ReadonlyMap<string, string>
  summaries: ReadonlyMap<string, LeadSummary>
} {
  const items = SAMPLES.map((sample) => {
    const at = now - sample.ago * MINUTE
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the board reads only these.
    return {
      key: sample.id,
      kind: 'chat',
      group: sample.group,
      repoId: sample.project,
      worktreeId: `wt-${sample.project}`,
      projectName: sample.project,
      tab: {
        contentType: 'agent-session',
        entityId: sample.id,
        label: sample.name,
        customLabel: sample.name
      },
      card: { lastAgentMessage: sample.reply.slice(0, 200), askSummary: sample.ask ?? null },
      sortAt: at,
      placedAt: at,
      unseen: sample.group === 'done'
    } as unknown as HqChatItem
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the board reads only these.
  const sessions = SAMPLES.map((sample) => ({
    sessionId: sample.id,
    project: sample.project,
    workspace: 'acme',
    name: sample.name,
    state: 'working',
    role: sample.isLead ? 'lead' : sample.lead ? 'worker' : null,
    tabOpen: true,
    lastActivityAt: now - sample.ago * MINUTE
  })) as unknown as HqLiveSession[]
  const wait = {
    id: 'wait-ann',
    direction: 'on-them',
    personId: 'ann',
    title: 'the wording of the receipt',
    detail: null,
    sourceRef: null,
    project: 'store',
    status: 'open',
    createdAt: now - 90 * MINUTE,
    agentSessionId: 'store-w2'
  } as unknown as PulseWaiting
  return {
    replies: new Map(SAMPLES.map((sample) => [sample.id, sample.reply])),
    summaries: new Map([
      [
        'store-lead',
        {
          itemId: 'summary',
          text: STATUS,
          newer: { at: now - 4 * MINUTE, text: 'The refund button is in review, nothing for you.' }
        }
      ]
    ]),
    facts: {
      room: 'acme',
      items,
      roomOfRepo: new Map(PROJECTS.map(([slug]) => [slug, 'acme'])),
      links: {
        links: SAMPLES.flatMap((sample) =>
          sample.lead
            ? [
                {
                  sessionId: sample.id,
                  parentSessionId: sample.lead,
                  via: 'launch' as const,
                  at: 1
                }
              ]
            : []
        ),
        continues: [],
        leadTitles: [
          {
            sessionId: 'store-lead',
            workspace: 'acme',
            project: 'store',
            label: 'Checkout',
            title: 'Checkout without extra steps'
          }
        ]
      },
      sessions,
      waits: [wait],
      names: new Map([['ann', 'Ann']]),
      repos: PROJECTS.map(([slug, displayName]) => ({ id: slug, displayName })),
      slugOfRepo: new Map(PROJECTS.map(([slug]) => [slug, slug])),
      hqRepoId: undefined,
      tileFamilies: hqPlusTileFamilies(PROJECTS.map(([slug]) => slug)),
      colorFor,
      draftOfKey: new Map([['notes-chat', 'Please add']]),
      dayStart: now - 12 * 60 * MINUTE
    }
  }
}
