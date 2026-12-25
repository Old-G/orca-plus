import { useEffect, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import { HqAnswerReadWatcher } from './HqAnswerReadWatcher'

const ASKS = ['on-screen', 'scrolled-off', 'covered', 'long', 'long-to-the-end'].map(
  (id): HqOwnerAskSeen => ({
    askId: id,
    sessionId: 'chat',
    askedAt: Date.now() - 60_000,
    text: id,
    state: 'answered',
    answeredAt: Date.now() - 30_000,
    itemId: `${id}-question`,
    answerItemId: id,
    seenAt: null
  })
)

let told: (ids: string[]) => void = () => {}
const noted: string[] = []

function Chat(): React.JSX.Element {
  const [read, setRead] = useState<string[]>([])
  useEffect(() => {
    told = setRead
  }, [])
  const row = (id: string, height = 40): React.JSX.Element => (
    <p data-native-chat-message-id={id} style={{ height }}>
      {id}: {read.includes(id) ? 'READ' : 'unread'}
    </p>
  )
  return (
    <div>
      <HqAnswerReadWatcher />
      <div style={{ height: 90, overflow: 'auto', border: '1px solid' }}>
        {row('on-screen')}
        <div style={{ height: 200 }} />
        {row('scrolled-off')}
      </div>
      <div style={{ position: 'relative' }}>
        {row('covered')}
        <div style={{ position: 'absolute', inset: 0, background: 'rgb(128 128 128 / 40%)' }} />
      </div>
      <div style={{ height: 60, overflow: 'auto' }}>{row('long', 300)}</div>
      <div
        style={{ height: 60, overflow: 'auto' }}
        ref={(box) => {
          box?.scrollTo(0, 300)
        }}
      >
        {row('long-to-the-end', 300)}
      </div>
      <output>read: {read.join(', ')}</output>
    </div>
  )
}

/** Only an answer whose end is in sight is noted, and only after three seconds. */
export const sight = defineFixture({
  width: 420,
  setup: () => {
    Object.assign(window.api.runtime, {
      call: async ({
        method,
        params
      }: {
        method: string
        params?: { asks: { askId: string }[] }
      }) => {
        if (method === 'hq.askSeen') {
          noted.push(...(params?.asks ?? []).map((ask) => ask.askId))
          told([...noted])
          return { ok: true, result: { ok: true } }
        }
        return {
          ok: true,
          result: {
            asks: ASKS.map((ask) => ({
              ...ask,
              seenAt: noted.includes(ask.askId) ? Date.now() : null
            }))
          }
        }
      }
    })
  },
  render: () => <Chat />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5_500))
  }
})
