// Custom build (C3b, owner 30.11 «как в Артефакте»): the Metro map renders as the v3 mock-up — a trunk
// per lead, a branch fanning to each chat, trains at their stations and the ball with whoever moves next.
// METRO_SNAPSHOT=<file.html> also writes the rendered map with HQ+'s CSS, for a screenshot next to the mock-up.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel, HqPlusWorkRun } from './hq-plus-work-view'

type Fake = {
  key: string
  title: string
  group: 'needs' | 'working' | 'quiet'
  reply?: string
  chip?: { label: string; tone: string }
  waits?: string
  ago?: number
}

vi.mock('@/i18n/i18n', () => ({
  translate: (_id: string, fallback: string, vars?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => vars?.[key] ?? '')
}))
vi.mock('../hq/HqChatAvatar', () => ({
  useHqChatTitle: (item: Fake) => item.title
}))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: (item: Fake) => ({ chip: item.chip ?? null, reply: item.reply ?? null })
}))
vi.mock('./HqPlusWork', () => ({
  NeedCard: () => null,
  lastReportOf: (_item: unknown, reply: string | null) => reply
}))

const NOW = 2_000_000_000_000
const MIN = 60_000

function chat(fake: Fake): HqChatItem {
  return { ...fake, sortAt: NOW - (fake.ago ?? 5) * MIN } as unknown as HqChatItem
}

function run(key: string, hub: Fake | null, chats: Fake[], leadSession: string | null = null) {
  const lead = hub ? chat(hub) : null
  const rows = [...(lead ? [lead] : []), ...chats.map(chat)].map((item) => ({ item, depth: 1 }))
  return {
    key,
    lead,
    hub: lead,
    leadSession,
    rows,
    counts: { chats: rows.length, projects: 1, working: 0, needsYou: 0 }
  } as unknown as HqPlusWorkRun
}

// The mock-up's own data (29.11 ~02:30), as chats.
const MODEL: HqPlusWorkModel = {
  needsYou: [],
  closedActiveToday: [],
  runs: [
    run('A', { key: 'lead3', title: 'LEAD · Вид сверху', group: 'quiet' }, [
      {
        key: 'm',
        title: 'W · Макет Вид сверху · макет v3',
        group: 'needs',
        reply: 'NEEDS DECISION: какой формат? https://github.com/o/r/pull/9',
        chip: { label: 'Needs you', tone: 'amber' },
        ago: 2
      },
      {
        key: 't4',
        title: 'W · T4 старый лид закрывается сам',
        group: 'needs',
        reply: 'DONE: PR #71 влит в custom',
        ago: 60
      },
      {
        key: 'r3',
        title: 'W · R3 письма старому лиду идут новому',
        group: 'needs',
        reply: 'DONE: PR #72 влит 677f38c519',
        ago: 40
      },
      {
        key: 'r2',
        title: 'W · R2 напоминание лиду о вопросе',
        group: 'quiet',
        reply: 'DONE: pytest 15 passed',
        ago: 12
      },
      { key: 'r1', title: 'W · R1 ресёрч: теряются ли отчёты', group: 'quiet', ago: 90 }
    ]),
    run('B', { key: 'lead12', title: 'LEAD · Samantha · ИИ поддержки', group: 'quiet' }, [
      {
        key: 's18',
        title: 'W · S18c сверка первых живых тредов',
        group: 'working',
        chip: { label: 'Working', tone: 'ice' },
        ago: 25
      },
      {
        key: 'pay',
        title: 'W · Pay три поля заказа во вью Pay',
        group: 'quiet',
        reply: 'BLOCKED: нужны три поля во вью',
        waits: 'Богдан',
        ago: 2 * 24 * 60
      }
    ]),
    run('C', { key: 'lead1', title: 'LEAD · lh-agents · первая линия', group: 'quiet' }, [
      {
        key: 'hd',
        title: 'W · HD MR в хаб по отзыву 👎',
        group: 'needs',
        reply: 'NEEDS DECISION: можно открыть MR? https://gitlab.com/x/-/merge_requests/4',
        ago: 24 * 60
      },
      {
        key: 'tok',
        title: 'W · Токен токен Claude для агента',
        group: 'needs',
        reply: 'BLOCKED: нужен токен',
        ago: 24 * 60
      },
      {
        key: 'rv',
        title: 'REVIEW · RV классы запросов 👾/🆕',
        group: 'working',
        chip: { label: 'Review', tone: 'ice' },
        ago: 10
      }
    ]),
    run(
      'D',
      null,
      [
        {
          key: 'k1',
          title: 'W · K1 чей team id для подписи',
          group: 'quiet',
          reply: 'NEEDS DECISION: чей team id?',
          ago: 40
        },
        {
          key: 'a9',
          title: 'W · A9 влить PR #48 в очередь',
          group: 'working',
          reply: 'https://github.com/o/r/pull/48',
          ago: 60
        }
      ],
      'closed-lead-4'
    )
  ]
}

const ACTIONS = {
  now: NOW,
  picked: null,
  onOpen: () => {},
  onOpenClosed: () => {},
  slugOf: () => 'orca-custom',
  colorOf: () => null,
  tileOf: () => ({}),
  colorOfProject: () => null,
  nameOf: () => 'LEAD · Роутер v2',
  waitOf: (item: HqChatItem) => {
    const who = (item as unknown as Fake).waits
    return who ? { who } : null
  }
} as unknown as HqPlusWorkActions

describe('Metro map (C3b, as the v3 mock-up)', () => {
  it('draws a trunk per line, a branch per chat and the six-key legend', async () => {
    const { HqPlusMetro } = await import('./HqPlusMetro')
    const html = renderToStaticMarkup(<HqPlusMetro model={MODEL} actions={ACTIONS} />)
    // Trunks: one 7-wide path per line, from You (x 92) to the lead (x 290).
    expect(html.match(/stroke-width="7"/g)).toHaveLength(4)
    // Branches: a curve from the lead's hub to each chat's row.
    expect(html.match(/d="M290,[\d.]+ C400,/g)).toHaveLength(12)
    expect(html.match(/class="hqmt-lg"/g)).toHaveLength(6)
    // Trains carry the chat's code; done-and-idle R1 gets the green check instead.
    expect(html).toContain('>T4<')
    expect(html).toContain('>R1<')
    // The person we wait on is named next to the ball; the closed lead is a dashed dot.
    expect(html).toContain('>Богдан<')
    expect(html).toContain('stroke-dasharray="2 2"')
    const out = process.env.METRO_SNAPSHOT
    if (out) {
      const css = [
        '../../../../../shared/hq-plus-views/hq-plus.css',
        '../../../../../shared/hq-plus-views/hq-plus-work.css',
        'hq-plus-metro.css'
      ]
        .map((file) => readFileSync(join(__dirname, file), 'utf8'))
        .join('\n')
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(
        out,
        `<!doctype html><meta charset="utf-8"><style>:root{--font-mono:ui-monospace,Menlo,monospace}body{margin:0;background:#050a10;font-family:system-ui,-apple-system,sans-serif}${css}</style><div class="hq-plus" style="padding:16px;width:1240px">${html}</div>`
      )
    }
  })
})
