import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { HqPlusWork } from './HqPlusWork'
import { hqPlusBoardOf } from './hq-plus-board-model'
import { hqPlusBoardSample } from './hq-plus-board-sample'
import './hq-plus.css'
import './hq-plus-work.css'
import './hq-plus-board.css'
import './hq-plus-paper.css'
import './hq-plus-palette.css'
import './hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const NOW = Date.now()
const { facts, summaries } = hqPlusBoardSample(NOW)
const { model, projects, readers } = hqPlusBoardOf(facts)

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
export const mac = defineFixture({
  width: 980,
  setup: stubFeed,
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
