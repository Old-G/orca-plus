import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { HqPlusWork } from './HqPlusWork'
import { hqPlusBoardOf, hqPlusWorkOf } from './hq-plus-board-model'
import { hqPlusBoardSample, hqPlusClosedSample } from './hq-plus-board-sample'
import { applyHqPlusDecor, applyHqPlusPalette } from './hq-plus-theme'
import type { HqPlusPalette } from '../../../../../shared/hq-plus-palette'
import type { HqPlusDecor } from '../../../../../shared/hq-plus-decor'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const NOW = Date.now()
const { facts, summaries } = hqPlusBoardSample(NOW)
const { model, projects, readers } = hqPlusBoardOf(facts)
const work = hqPlusWorkOf({ ...facts, sessions: [...facts.sessions, ...hqPlusClosedSample(NOW)] })

function stubFeed(): void {
  const snapshot = new Map(
    [...summaries].map(([sessionId, leadSummary]) => [
      sessionId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only these.
      { sessionId, leadSummary } as AgentSessionStatusSummary
    ])
  )
  Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
    activate: () => () => {},
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    subscribeSession: () => () => {}
  })
}

/** The Mac's Board on the chats the phone's Board is checked with. */
const board = (palette: HqPlusPalette, decor: HqPlusDecor, width = 980) =>
  defineFixture({
    width,
    setup: () => {
      stubFeed()
      applyHqPlusPalette(document.documentElement, palette)
      applyHqPlusDecor(document.documentElement, decor)
    },
    render: () => (
      <div
        className="hq-plus"
        style={{ position: 'static', height: 'auto', maxHeight: 'none', overflow: 'visible' }}
      >
        <div className="hqw-board" style={{ padding: 8 }}>
          <HqPlusWork
            board
            model={model}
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
        </div>
      </div>
    )
  })

/** The Mac's Work on the same chats and a day of closed ones. */
const workView = (width: number) =>
  defineFixture({
    width,
    setup: () => {
      stubFeed()
      applyHqPlusPalette(document.documentElement, 'classic')
      applyHqPlusDecor(document.documentElement, 'full')
    },
    render: () => (
      <div
        className="hq-plus"
        style={{ position: 'static', height: 'auto', maxHeight: 'none', overflow: 'visible' }}
      >
        <div style={{ padding: 8 }}>
          <HqPlusWork
            model={work.model}
            actions={{
              ...work.readers,
              now: NOW,
              picked: null,
              onOpen: () => {},
              onOpenClosed: () => {},
              colorOfProject: (project) => project && facts.colorFor(project),
              draftOfSession: (id) => (id === 'closed-1' ? 'Please add' : null)
            }}
          />
        </div>
      </div>
    )
  })

export const macWork = workView(1180)
export const macWorkNarrow = workView(390)

export const mac = board('classic', 'full')
export const macClassicCalm = board('classic', 'calm')
export const macGraphiteFull = board('graphite', 'full')
export const macGraphiteCalm = board('graphite', 'calm')
/** The phone's width: what the phone's rows are compared with. */
export const macNarrow = board('classic', 'full', 390)
