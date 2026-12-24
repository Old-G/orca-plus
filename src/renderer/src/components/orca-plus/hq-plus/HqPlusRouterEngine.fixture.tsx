import { useEffect, useState } from 'react'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { OgeHint, OgeWhy } from '../../../../../shared/oge-answer'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusRouter } from './HqPlusRouter'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const AT = 1800000000000

function card(n: number, author: string, text: string, trust: OgeHint['trust'] | null) {
  const intake: HqIntake = {
    channel: `D10${n}`,
    ts: `180000000${n}.000100`,
    threadTs: null,
    author,
    authorSlackId: `U10${n}`,
    venue: 'dm',
    text,
    links: [],
    files: [],
    permalink: null,
    at: AT - n * 60_000,
    repoId: 'store',
    project: 'Store',
    summary: '',
    route: {
      target: `chat-${n}`,
      targetTitle: n === 1 ? 'Store labels' : 'Store reports',
      repoId: 'store',
      project: 'Store',
      level: 'worker',
      how: 'model',
      why: `${author} wrote to this chat before`,
      auto: false,
      alternatives: [],
      confidence: 0.86,
      model: null
    }
  }
  const { title, body, refId } = hqIntakeBellItem(intake)
  const old: PulseInboxItem = {
    id: `engine-card-${n}`,
    kind: HQ_INTAKE_KIND,
    title,
    body: body ?? null,
    urgency: 'normal',
    refKind: null,
    refId: refId ?? null,
    actions: [],
    dedupeKey: null,
    createdAt: AT - n * 60_000,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
  const members = [{ id: old.id, refId: old.refId }]
  return {
    old,
    oge: {
      ...old,
      engine: { kind: 'oge' as const, members, chat: null, trust, needs: 'unsure' as const }
    }
  }
}
const cards = [
  card(1, 'Ann', 'The label is on the list, can you check it?', null),
  card(2, 'Bob', 'When will the report be ready?', 'sort')
]

/** The real screen over a stand-in main process that only keeps the switch. */
function Stage({ why }: { why: OgeWhy | null }): React.JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const { pulseBell, runtime } = window.api
    const before = useAppStore.getState().settings
    const listeners = new Set<() => void>()
    const isOge = (): boolean => useAppStore.getState().settings?.hqRouterEngine === 'oge'
    const setRouterEngine: typeof pulseBell.setRouterEngine = async (hqRouterEngine) => {
      useAppStore.setState(({ settings }) => ({
        settings: settings && { ...settings, hqRouterEngine }
      }))
      listeners.forEach((listener) => listener())
    }
    Reflect.set(window.api, 'pulseBell', {
      ...pulseBell,
      list: async () => cards.map(({ old, oge }) => (isOge() && !why ? oge : old)),
      markRead: async () => {},
      onChanged: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      setRouterEngine
    })
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async () => ({ ok: true, result: { hints: {}, why: isOge() ? why : null } })
    })
    useAppStore.setState({ settings: before ?? ({} as NonNullable<typeof before>) })
    setReady(true)
    return () => {
      Reflect.set(window.api, 'pulseBell', pulseBell)
      Reflect.set(window.api, 'runtime', runtime)
      useAppStore.setState({ settings: before })
    }
  }, [why])
  return ready ? (
    <div
      className="hq-plus relative p-4 [transform:translateZ(0)]"
      style={{ height: 680, gridTemplateRows: 'minmax(0, 1fr)' }}
    >
      <HqPlusRouter now={AT + 60_000} onTake={() => {}} />
    </div>
  ) : null
}

const screen = (press: 'Old' | 'OGE', why: OgeWhy | null, shows: string) =>
  defineFixture({
    width: 760,
    render: () => <Stage key={`${press}-${why}`} why={why} />,
    interact: async (frame) => {
      const side = () =>
        [...frame.querySelectorAll<HTMLButtonElement>('.hqr-mode button')].find(
          (button) => button.textContent === press
        )
      const deadline = performance.now() + 8_000
      while (
        side()?.getAttribute('aria-pressed') !== 'true' ||
        !frame.textContent?.includes(shows)
      ) {
        if (performance.now() > deadline) {
          throw new Error(`The router did not switch to ${press}`)
        }
        if (side()?.getAttribute('aria-pressed') === 'false') {
          side()?.click()
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  })

export const old = screen('Old', null, 'Store labels')
export const oge = screen('OGE', null, 'OGE has not answered yet')
export const reason = screen('OGE', 'stale', 'OGE stopped')
