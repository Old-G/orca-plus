import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { HqPlusWork } from './HqPlusWork'
import { hqPlusBoardOf } from './hq-plus-board-model'
import { hqPlusBoardSample } from './hq-plus-board-sample'
import { applyHqPlusDecor, applyHqPlusPalette } from './hq-plus-theme'
import type { HqStatusLine } from '../../../../../shared/hq-status-line'
import type { HqPlusPalette } from '../../../../../shared/hq-plus-palette'
import type { HqPlusDecor } from '../../../../../shared/hq-plus-decor'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const NOW = Date.now()
const { facts, summaries } = hqPlusBoardSample(NOW)
const sample = hqPlusBoardOf(facts)
const STATUS_LINES: Record<string, HqStatusLine> = {
  'store-w3': { kind: 'overdue', text: 'will check at 13:33' },
  'notes-chat': { kind: 'quiet', text: 'the word of Ann' }
}
const silent = hqPlusBoardOf({
  ...facts,
  sessions: facts.sessions.map((session) => ({
    ...session,
    statusLine: STATUS_LINES[session.sessionId]
  }))
})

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
const board = (
  palette: HqPlusPalette,
  decor: HqPlusDecor,
  width = 980,
  { model, projects, readers } = sample
) =>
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

export const mac = board('classic', 'full')
export const macClassicCalm = board('classic', 'calm')
export const macGraphiteFull = board('graphite', 'full')
export const macGraphiteCalm = board('graphite', 'calm')
export const macMidnightCalm = board('midnight', 'calm')
/** The phone's width: what the phone's rows are compared with. */
export const macNarrow = board('classic', 'full', 390)
/** Two unread chats: one missed the check it promised, one still waits. */
export const macSilent = board('classic', 'full', 980, silent)
