import type { JSX } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '../../../i18n/i18n'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { HqProgressFacts } from '../../../../../shared/hq-progress'
import type { HqWorkStageRecord } from '../../../../../shared/hq-work-stage'
import { HqPlusTreeSwitch } from './HqPlusTreeSwitch'
import { HqPlusWork } from './HqPlusWork'
import { hqPlusBoardOf } from './hq-plus-board-model'
import { hqPlusBoardSample } from './hq-plus-board-sample'
import { setHqPlusTreeMode, type HqPlusTreeMode } from './hq-plus-tree-mode'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-progress.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'

const NOW = Date.now()
const HOUR = 3_600_000
const { facts: board } = hqPlusBoardSample(NOW)
const { model, projects, readers } = hqPlusBoardOf(board)

// The part of the plan each goal is in; «archive» has no open chat, «notes» has no goal.
const GOALS: readonly [
  task: string,
  project: string,
  title: string,
  stage: HqWorkStageRecord['stage']
][] = [
  ['T1', 'archive', 'Old orders open in a second', 'doing'],
  ['T2', 'support', 'First answer within a minute', 'works'],
  ['T3', 'store', 'Refund from the order page', 'checking'],
  ['T4', 'store', 'Receipt says what was returned', 'plan'],
  ['T5', 'store', 'Load test at 400 orders a minute', 'doing'],
  ['T6', 'billing', 'Invoices in two currencies', 'doing'],
  ['T7', 'store', 'Cart keeps its items after a sign-in', 'accepted'],
  ['T8', 'store', 'Delivery price before the payment', 'accepted'],
  ['T9', 'notes', 'Search finds a note by its tag', 'accepted']
]
// The plan calls these done; the first one's chat was recorded, the others have none.
const CLOSED: readonly [task: string, project: string, title: string][] = [
  ['T10', 'archive', 'Old invoices move to cold storage'],
  ['T11', 'archive', 'Export of a whole year in one file'],
  ['T12', 'store', 'Empty basket says what to do next']
]
// His own chats without a plan: one goes on, two are closed.
const OWN: readonly [id: string, project: string, title: string, closed: boolean][] = [
  ['own-1', 'support', 'Why did the night export stop', false],
  ['own-2', 'support', 'Compare two mail providers', true],
  ['own-3', 'support', 'Draft of the autumn price list', true]
]
const progress: HqProgressFacts = {
  chats: OWN.map(([first, project, title, closed]) => ({
    first,
    chats: [first],
    last: first,
    title,
    project,
    repoId: project,
    closed,
    planned: false
  })),
  works: [
    {
      key: 'plan',
      title: 'Orders without a call',
      planPath: '/hq/runs/plan.md',
      state: 'going',
      stateWhy: '',
      chats: [],
      leads: [],
      tasks: [...GOALS, ...CLOSED].map(([id, project, title], index) => ({
        id,
        task: title,
        project,
        sessionId: id === 'T10' ? 'goal-T10' : null,
        status: index < GOALS.length ? '' : 'DONE',
        done: index >= GOALS.length,
        kept: true as const
      }))
    }
  ],
  tasks: GOALS.map(([task, , , stage], index) => {
    const record = {
      id: index + 1,
      work: 'plan',
      task,
      stage,
      by: stage === 'accepted' ? ('owner' as const) : ('agent' as const),
      sessionId: stage === 'accepted' ? null : `goal-${task}`,
      // One press accepted the store's two.
      at: NOW - (task === 'T9' ? 3 : 1) * HOUR,
      evidence: null,
      partial: null,
      report: null,
      ask: null,
      note: null
    }
    return { work: 'plan', task, current: record, stages: [record], report: null, ask: null }
  })
}
const repos = [...board.repos, { id: 'archive', displayName: 'Archive' }].map((repo) => ({
  ...repo,
  path: `/repos/${repo.id}`,
  badgeColor: '',
  addedAt: 0
}))

/** The Board's three columns with the screen's own classes; the feed is an empty stand-in. */
function Board({
  left,
  approves,
  mode
}: {
  left: number
  approves: number
  mode: HqPlusTreeMode
}): JSX.Element {
  const on = mode === 'progress'
  return (
    <div
      className="hq-plus"
      style={{ position: 'static', display: 'flex', flexDirection: 'column', height: 860 }}
    >
      <div
        className="hqp-body"
        data-board="true"
        data-progress={on ? 'true' : undefined}
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a CSS variable.
        style={{ '--hqs-left': `${left}px`, flex: 1 } as React.CSSProperties}
      >
        <section className="hqp-side-wrap hqp-feed hqb-feed" style={{ width: left }} inert={on}>
          FEED
        </section>
        <div className="hqp-resize">
          <i />
        </div>
        <main className="hqp-feed hqw-main hqb-tree">
          <HqPlusTreeSwitch
            model={model}
            sessions={new Map(board.sessions.map((item) => [item.sessionId, item]))}
            links={board.links}
            slugOf={() => null}
            shows={() => true}
            hqPath="/hq"
            now={NOW}
            approves={approves}
            onShowApproves={() => {}}
            openListed={() => true}
            onOpenReport={() => {}}
            onOpenLink={() => {}}
          >
            {(beside) => (
              <HqPlusWork
                model={model}
                beside={beside}
                projects={projects}
                actions={{
                  ...readers,
                  now: NOW,
                  picked: null,
                  onOpen: () => {},
                  onOpenClosed: () => {},
                  colorOfProject: () => null,
                  launch: () => null
                }}
              />
            )}
          </HqPlusTreeSwitch>
        </main>
        <div className="hqp-resize">
          <i />
        </div>
        <aside className="hqp-ctx" style={{ width: 420 }}>
          CHAT
        </aside>
      </div>
    </div>
  )
}

const shot = (
  width: number,
  {
    left = 640,
    approves = 0,
    language = 'en',
    mode = 'progress',
    down = 0,
    aside = 0,
    press = []
  }: {
    left?: number
    approves?: number
    language?: 'en' | 'ru'
    mode?: HqPlusTreeMode
    down?: number
    aside?: number
    /** Pressed in turn, each by the start of its words. */
    press?: readonly string[]
  } = {}
) =>
  defineFixture({
    width: width + 32,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Progress reads only these.
    store: { repos } as never,
    setup: () => {
      Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
        activate: () => () => {},
        getSnapshot: () => new Map(),
        subscribe: () => () => {},
        subscribeSession: () => () => {}
      })
      window.api.runtime.call = (async () => ({ ok: true, result: progress })) as never
      setHqPlusTreeMode(mode)
    },
    render: () => <Board left={left} approves={approves} mode={mode} />,
    interact: async (frame) => {
      const word = language === 'ru' ? 'Чаты' : 'Chats'
      for (let tries = 0; tries < 40 && !frame.textContent?.includes(word); tries += 1) {
        await setRendererUiLanguage(language)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      for (const words of press) {
        const button = [...frame.querySelectorAll('button')].find((one) =>
          one.textContent?.trim().startsWith(words)
        )
        button?.click()
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      frame.querySelector('.hqb-tree')?.scrollTo(0, down)
      frame.querySelector('.hqs-row .hqs-cell')?.scrollTo(aside, 0)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  })

export const wide = shot(1700)
export const wideDown = shot(1700, { down: 420, approves: 3 })
export const ru = shot(1700, { language: 'ru', approves: 3 })
export const feedWidth = shot(1500, { left: 380 })
export const feedWidthAside = shot(1500, { left: 380, aside: 240, language: 'ru' })
export const narrow = shot(1100, { left: 380, approves: 2 })
export const chats = shot(1700, { mode: 'chats' })
const CLOSED_LINE = 'Orders without a call ·'
export const closedChat = shot(1700, { press: [CLOSED_LINE, 'Empty basket'] })
export const closedChatRu = shot(1700, {
  language: 'ru',
  press: [CLOSED_LINE, 'Empty basket']
})
export const accepted = shot(1700, { press: ['Accepted'], down: 4000 })
export const acceptedRu = shot(1700, { language: 'ru', press: ['Принят'], down: 4000 })
export const ownChats = shot(1700, { press: ['Chats ·'], down: 420 })
export const ownChatsRu = shot(1700, { language: 'ru', press: ['Чаты ·'], down: 420 })
