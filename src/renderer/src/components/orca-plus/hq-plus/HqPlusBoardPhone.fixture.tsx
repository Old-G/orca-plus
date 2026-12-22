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
const { facts, replies, summaries } = hqPlusBoardSample(NOW)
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

/** The chats' own messages, which an opened lead row reads. */
function stubChats(): void {
  const { runtime } = window.api
  const call = runtime.call.bind(runtime)
  const say = (itemId: string, text: string, at: number) => ({
    itemId,
    observedAt: at,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  })
  Object.assign(runtime, {
    call: (request: Parameters<typeof runtime.call>[0]) => {
      const { sessionId = '', itemId } = Object(request.params) as Record<string, string>
      const summary = summaries.get(sessionId)
      const newest = summary?.newer?.text ?? replies.get(sessionId) ?? ''
      const at = summary?.newer?.at ?? NOW
      const items = [
        ...(summary ? [say(summary.itemId, summary.text, at - 60_000)] : []),
        say('newest', newest, at)
      ]
      const result =
        request.method === 'agentSession.history'
          ? { ok: true, page: { items, hasOlder: false } }
          : request.method === 'agentSession.item'
            ? { item: items.find((item) => item.itemId === itemId) ?? null }
            : null
      return result
        ? Promise.resolve({ id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } })
        : call(request)
    }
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

/** Its first lead opened in place. */
export const macLeadOpen = defineFixture({
  ...mac,
  setup: () => {
    stubFeed()
    stubChats()
  },
  interact: async (frame) => {
    await new Promise((done) => setTimeout(done, 300))
    frame.querySelector<HTMLElement>('.hqw-whole')?.click()
    await new Promise((done) => setTimeout(done, 300))
  }
})
