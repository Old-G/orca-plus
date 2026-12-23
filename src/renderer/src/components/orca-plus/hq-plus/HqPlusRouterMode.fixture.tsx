import { useEffect, useState } from 'react'
import { hqRouterModeUpdate } from '../../../../../shared/hq-router-mode'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusRouter } from './HqPlusRouter'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const AT = 1800000000000
const intake: HqIntake = {
  channel: 'D100',
  ts: '1800000000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'The label is on the list, can you check it?',
  links: [],
  files: [],
  permalink: null,
  at: AT,
  repoId: 'store',
  project: 'Store',
  summary: '',
  route: {
    target: 'worker',
    targetTitle: 'Store labels',
    repoId: 'store',
    project: 'Store',
    level: 'worker',
    how: 'model',
    why: 'Ann wrote to this chat about labels',
    auto: false,
    alternatives: [],
    confidence: 0.86,
    model: 'Jev'
  }
}
const bell = hqIntakeBellItem(intake)
const item: PulseInboxItem = {
  id: 'router-mode-card',
  kind: HQ_INTAKE_KIND,
  title: bell.title,
  body: bell.body ?? null,
  urgency: 'normal',
  refKind: null,
  refId: bell.refId ?? null,
  actions: [],
  dedupeKey: null,
  createdAt: AT,
  readAt: null,
  doneAt: null,
  doneAction: null
}

/** The real screen over a stand-in main process that only keeps the mode. */
function Stage(): React.JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const bridge = window.api.pulseBell
    const before = useAppStore.getState().settings
    const setRouterMode: typeof bridge.setRouterMode = async (mode) =>
      useAppStore.setState(({ settings }) => ({
        settings: settings && { ...settings, ...hqRouterModeUpdate(settings, mode, AT) }
      }))
    Reflect.set(window.api, 'pulseBell', {
      ...bridge,
      list: async () => [item],
      onChanged: () => () => {},
      setRouterMode
    })
    useAppStore.setState({ settings: before ?? ({} as NonNullable<typeof before>) })
    setReady(true)
    return () => {
      Reflect.set(window.api, 'pulseBell', bridge)
      useAppStore.setState({ settings: before })
    }
  }, [])
  return ready ? (
    <div className="hq-plus relative h-[420px] p-4 [transform:translateZ(0)]">
      <HqPlusRouter now={AT + 60_000} onTake={() => {}} />
    </div>
  ) : null
}

const screen = (press: 'Auto' | 'Manual') =>
  defineFixture({
    width: 720,
    render: () => <Stage />,
    interact: async (frame) => {
      const side = () =>
        [...frame.querySelectorAll<HTMLButtonElement>('.hqr-mode button')].find(
          (button) => button.textContent === press
        )
      const deadline = performance.now() + 8_000
      while (!frame.querySelector('.hqr-card') || side()?.getAttribute('aria-pressed') !== 'true') {
        if (performance.now() > deadline) {
          throw new Error(`The router did not switch to ${press}`)
        }
        side()?.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  })

export const auto = screen('Auto')
export const manual = screen('Manual')
