import { Suspense } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { HqModeSwitch } from '../hq/HqModeSwitch'
import HqScreen from '../hq/HqScreen'
import { OgPage } from '../og-plus/OgPlusScreen'
import { ogRows } from '../og-plus/og-plus-data'

const item = (id: string, text: string): PulseInboxItem => ({
  id,
  kind: 'hq-intake',
  title: text,
  body: text,
  urgency: 'urgent',
  refKind: 'slack-message',
  refId: JSON.stringify({
    channel: 'sample',
    ts: id,
    venue: 'dm',
    author: 'Ann',
    project: 'Магазин',
    text,
    pasted: true,
    route: {
      target: 'stock',
      targetTitle: 'Сверка остатков',
      project: 'Магазин',
      repoId: null,
      level: 'worker',
      how: 'model',
      why: 'Ответ в ветке сверки',
      auto: false,
      alternatives: [],
      confidence: 0.9,
      model: 'sample'
    }
  }),
  actions: [],
  dedupeKey: null,
  createdAt: 1,
  readAt: null,
  doneAt: null,
  doneAction: null
})
const first = item('1', 'Уточните срок доставки')
const selected = item('2', 'Сверьте остатки за вчера, 42 строки.')
const answer = {
  ...selected,
  kind: 'hq-waiting-reply',
  refId: JSON.stringify({
    byHand: true,
    waitingId: 'example',
    sessionId: 'stock',
    author: 'Ann',
    question: 'Какой период выгрузить?',
    reply: 'За вчера, 42 строки.',
    replyTs: String(Math.floor(Date.now() / 1000) - 60),
    project: 'Магазин'
  })
}
function Example({ second }: { second: PulseInboxItem }) {
  const view = useAppStoreKey('activeView')
  const rows = ogRows(
    {
      feed: { inbox: [first, second], entries: [], sessions: [], now: 2 },
      sessions: null,
      people: [],
      waits: [],
      stats: null
    },
    [],
    [],
    null,
    true
  )
  return (
    <div style={{ height: 760 }}>
      <div className="p-2">
        <HqModeSwitch />
      </div>
      <Suspense fallback={null}>
        {view === 'hq' ? (
          <HqScreen />
        ) : (
          <OgPage rows={rows} scope="Все комнаты" state="Пример" status={[]} reload={() => {}} />
        )}
      </Suspense>
    </div>
  )
}
function router(second: PulseInboxItem, gone = false, preview = false, draft = false) {
  const watches = new Set<() => void>()
  let removed = false
  return {
    width: 1150,
    store: { activeView: 'og' as const },
    setup: () => {
      removed = gone
      Object.assign(window.api, {
        pulseBell: {
          list: async () => (removed ? [first] : [first, second]),
          onChanged: (fn: () => void) => {
            watches.add(fn)
            return () => watches.delete(fn)
          }
        }
      })
      Object.assign(window.api.runtime, { call: async () => ({ ok: true, result: {} }) })
    },
    render: () => <Example second={second} />,
    interact: async (frame: HTMLElement) => {
      const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      frame.querySelectorAll<HTMLButtonElement>('nav button')[2].click()
      await paint()
      frame.querySelectorAll<HTMLButtonElement>('.og-item')[1].click()
      await paint()
      if (preview) {
        return
      }
      frame.querySelector<HTMLButtonElement>('.og-detail button')!.click()
      for (let i = 0; i < 500; i++) {
        await paint()
        if (draft && frame.querySelector('.hqr-card')) {
          const pick = Array.from(
            frame.querySelectorAll<HTMLButtonElement>('.hqr-acts button')
          ).find((button) => button.textContent === 'Other chat…')
          if (!pick) {
            throw new Error('Picker unavailable')
          }
          pick.click()
          for (let j = 0; j < 100; j++) {
            await paint()
            const field = frame.querySelector<HTMLTextAreaElement>('.hqp-take textarea')
            if (!field) {
              continue
            }
            const prototype = Object.getPrototypeOf(field)
            Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(
              field,
              'Уточнить период перед сверкой'
            )
            field.dispatchEvent(new Event('input', { bubbles: true }))
            await paint()
            removed = true
            watches.forEach((fn) => fn())
            await paint()
            return
          }
          throw new Error('Picker failed to load')
        }
        if (frame.querySelector('.hqr-card') || frame.textContent?.includes('больше недоступна')) {
          return
        }
      }
      throw new Error('No selected route')
    }
  }
}
export const intake = defineFixture(router(selected))
export const waiting = defineFixture(router(answer))
export const removed = defineFixture(router(selected, true))

export const preview = defineFixture(router(selected, false, true))

export const pendingDraft = defineFixture(router(selected, false, false, true))
