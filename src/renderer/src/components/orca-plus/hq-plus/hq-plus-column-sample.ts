// Custom build (hq-plus-views): invented rows for the Board's column — every block has something in it — so
// the fixture and the tests hold the phone's column against the Mac's on the same feed.
import type { HqPlusCard, HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import type {
  HqPlusProjectCard,
  HqPlusProjectFeed
} from '../../../../../shared/hq-plus-project-cards'
import type { HqPlusProjectLine } from '../../../../../shared/hq-plus-project-lines'

const MINUTE = 60_000

const blank = {
  room: 'acme',
  address: null,
  sessionId: null,
  personId: null,
  open: true,
  entry: null,
  inbox: null,
  links: [],
  conversation: null,
  done: null
}

function lineOf(
  now: number,
  id: string,
  minutes: number,
  card: { type: string; title: string; body?: string; [key: string]: unknown },
  over: Partial<HqPlusProjectLine> = {}
): HqPlusProjectLine {
  const at = now - minutes * MINUTE
  return {
    id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these.
    card: {
      ...blank,
      kind: 'card',
      id,
      at,
      project: 'acme-app',
      ...card
    } as unknown as HqPlusCard,
    badge: { label: 'SLACK', tone: 'bg' },
    who: null,
    personId: null,
    what: card.title,
    since: at,
    at,
    replied: false,
    sessionId: null,
    ...over
  }
}

export function hqPlusColumnSample(now: number): {
  feed: HqPlusProjectFeed
  activity: HqPlusLogItem[]
} {
  const at = (minutes: number): number => now - minutes * MINUTE
  const empty: HqPlusProjectCard = {
    slug: '',
    unsorted: false,
    approve: [],
    you: [],
    fyi: [],
    persons: [],
    waits: 0,
    oldestWaitAt: null,
    today: [],
    chats: [],
    lastAt: 0,
    compact: false,
    chatHits: [],
    shown: { approve: true, you: true, fyi: false, wait: true, today: true, chats: true }
  }
  const chat = (key: string, title: string, state: 'asks' | 'working', minutes: number) => ({
    key,
    project: 'acme-app',
    state,
    sessionId: key,
    title,
    at: at(minutes),
    line: null,
    question: null
  })
  const cards: HqPlusProjectCard[] = [
    {
      ...empty,
      slug: 'acme-api',
      you: [
        lineOf(
          now,
          'note-1',
          90,
          { type: 'wait', title: 'Bob: the spec for exports' },
          { who: 'Bob' }
        )
      ],
      today: [
        {
          id: 'today-1',
          at: at(200),
          kind: 'sent',
          text: 'The export runs nightly now.',
          to: '#general'
        } as HqPlusProjectCard['today'][number]
      ],
      lastAt: at(90)
    },
    {
      ...empty,
      slug: 'acme-app',
      approve: [
        lineOf(now, 'approve-1', 10, {
          type: 'approve',
          title: 'Slack · #general',
          body: 'Ann, the billing page ships today.'
        })
      ],
      you: [
        lineOf(
          now,
          'reply-1',
          20,
          { type: 'reply', title: 'Which plan goes first?', body: 'Monthly or yearly?' },
          { who: 'Ann' }
        )
      ],
      persons: [
        {
          name: 'Bob',
          oldestAt: at(2880),
          waits: [{ id: 'w1', title: 'Dashboard access', at: at(2880) }] as never
        }
      ],
      waits: 1,
      oldestWaitAt: at(2880),
      chats: [
        chat('ask-1', 'Billing plans', 'asks', 15),
        chat('work-1', 'Release notes', 'working', 1)
      ],
      lastAt: at(10)
    }
  ]
  const line = (id: string, minutes: number, title: string, sessionId: string | null) => ({
    ...blank,
    kind: 'line',
    id,
    at: at(minutes),
    journalKind: 'router.outcome',
    title,
    project: 'acme-app',
    sessionId
  })
  return {
    feed: { cards, counts: { approve: 1, asks: 1, move: 2, wait: 1, fyi: 0 }, fyi: [] },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only these.
    activity: [
      line('act-1', 12, 'Ann: the export is slow → Billing plans', 'ask-1'),
      line('act-2', 40, 'Bob: thanks — no action', null)
    ] as unknown as HqPlusLogItem[]
  }
}
