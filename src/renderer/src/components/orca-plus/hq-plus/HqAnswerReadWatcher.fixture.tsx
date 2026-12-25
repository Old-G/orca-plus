import { useEffect, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HqOwnerAskSeen, HqOwnerAskState } from '../../../../../shared/hq-owner-asks'
import { HqAnswerReadWatcher } from './HqAnswerReadWatcher'

type Case = {
  id: string
  state?: HqOwnerAskState
  /** The answer's own height and what stands under it, in a chat 60px high. */
  height: number
  below: number
  atEnd?: boolean
  covered?: boolean
  olderPage?: boolean
}

const CASES: Case[] = [
  { id: 'end-in-sight', height: 30, below: 300 },
  { id: 'long-no-end', height: 300, below: 300 },
  { id: 'covered', height: 30, below: 300, covered: true },
  { id: 'later-turns-at-end', height: 30, below: 300, atEnd: true },
  { id: 'older-page-end', height: 30, below: 300, atEnd: true, olderPage: true },
  { id: 'stopped', state: 'stopped', height: 300, below: 300 },
  { id: 'waiting', state: 'waiting', height: 30, below: 0 }
]

const ASKS = CASES.map(
  ({ id, state = 'answered' }): HqOwnerAskSeen => ({
    askId: id,
    sessionId: id,
    askedAt: Date.now() - 60_000,
    state,
    answeredAt: state === 'waiting' ? null : Date.now() - 30_000,
    itemId: `${id}-question`,
    answerItemId: state === 'answered' ? `${id}-answer` : null,
    seenAt: null
  })
)

let told: (ids: string[]) => void = () => {}
const noted: string[] = []

function Chat({ id, height, below, atEnd, covered, olderPage }: Case): React.JSX.Element {
  return (
    <div
      data-native-chat-of={id}
      data-native-chat-older-page={olderPage ? '' : undefined}
      style={{ position: 'relative' }}
    >
      <div
        data-native-chat-scroll
        style={{ height: 60, overflow: 'auto', border: '1px solid' }}
        ref={(box) => {
          box?.scrollTo(0, atEnd ? box.scrollHeight : 0)
        }}
      >
        <p data-native-chat-message-id={`${id}-answer`} style={{ height, margin: 0 }}>
          the answer
        </p>
        <div style={{ height: below }} />
      </div>
      {covered ? (
        <div style={{ position: 'absolute', inset: 0, background: 'rgb(128 128 128 / 40%)' }} />
      ) : null}
    </div>
  )
}

function Chats(): React.JSX.Element {
  const [read, setRead] = useState<string[]>([])
  useEffect(() => {
    told = setRead
  }, [])
  return (
    <div>
      <HqAnswerReadWatcher />
      {CASES.map((one) => (
        <section key={one.id}>
          {one.id}: {read.includes(one.id) ? 'READ' : 'unread'}
          <Chat {...one} />
        </section>
      ))}
    </div>
  )
}

/** Read: end-in-sight, later-turns-at-end, stopped. Unread: long-no-end, covered, older-page-end, waiting. */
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
            shown: true,
            asks: ASKS.map((ask) => ({
              ...ask,
              seenAt: noted.includes(ask.askId) ? Date.now() : null
            }))
          }
        }
      }
    })
  },
  render: () => <Chats />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5_500))
  }
})
