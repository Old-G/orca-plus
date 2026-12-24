import type { OutgoingApprovalOptions } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { OutgoingApprovalCard, OutgoingApprovalToast } from './OutgoingApprovalCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'

const AT = Date.UTC(2026, 0, 10, 12)
const DAY = 86_400_000

const everything: OutgoingApprovalOptions = {
  move: {
    to: 'clickup',
    task: { id: 'TASK-1', name: 'Returns report', url: 'https://acme.example/t1' }
  },
  threads: [
    { ts: '1700000000.000100', said: 'Which days does the report cover?', at: AT - DAY },
    { ts: '1700000000.000200', said: '', at: AT - 2 * DAY }
  ],
  work: {
    current: 'work-one',
    suggested: true,
    choices: [
      { id: 'work-one', title: 'Returns report', why: 'The same channel' },
      { id: 'work-two', title: 'Store checkout', why: 'The same person' }
    ]
  },
  source: {
    author: 'Ann',
    where: '#acme-hub',
    at: AT - DAY,
    text: 'Can we read the orders until Friday?\nFor the November returns report.',
    link: 'https://acme.example/p1'
  },
  always: { targetName: 'DM with Ann' }
}
const nothing: OutgoingApprovalOptions = { move: null, threads: [] }

const button = (frame: HTMLElement, name: string): HTMLButtonElement => {
  const found = [...frame.querySelectorAll('button')].find((one) => one.textContent === name)
  if (!found) {
    throw new Error(`no button «${name}»`)
  }
  return found
}
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 100))

let made = 0
function shot({
  options = everything,
  decide,
  interact,
  toast = false,
  spaces,
  ...more
}: {
  options?: OutgoingApprovalOptions
  decide?: () => Promise<boolean>
  interact?: (frame: HTMLElement) => void
  toast?: boolean
  spaces?: HqSpace[]
} & Partial<PulseInboxItem> = {}) {
  let item: PulseInboxItem
  return defineFixture({
    width: 400,
    setup: () => {
      // Why a new id each time: a decided card and its loaded options are remembered by id.
      made += 1
      item = {
        id: `inbox-${made}`,
        kind: 'decision',
        title: 'Approve an outgoing action',
        body: 'Thread in #acme-hub: Ann\nSlack · send message → #acme-hub · in a thread · from «Docs»\nYes, read access until Friday.\n\nThe report is ready on Thursday.',
        urgency: 'urgent',
        refKind: 'outgoing-approval',
        refId: `draft-${made}`,
        actions: [{ id: 'edit', label: 'Edit' }],
        dedupeKey: null,
        createdAt: AT,
        readAt: null,
        doneAt: null,
        doneAction: null,
        ...more
      }
      if (spaces) {
        Reflect.set(window.api, 'runtime', {
          ...window.api.runtime,
          call: () => Promise.resolve({ ok: true, result: { spaces } })
        })
      }
      Reflect.set(window.api, 'outgoingApproval', {
        options: () => Promise.resolve(options),
        decide: decide ?? (() => new Promise<boolean>(() => {}))
      })
    },
    interact: async (frame) => {
      await settled()
      interact?.(frame)
      await settled()
    },
    render: () => (
      <div className="hq-plus hqp-root bg-background p-3 text-foreground">
        {toast ? <OutgoingApprovalToast item={item} /> : <OutgoingApprovalCard item={item} />}
      </div>
    )
  })
}

const heldClick = (frame: HTMLElement): void => {
  button(frame, 'Reject').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
}

export const plain = shot({ options: nothing })
export const full = shot()
export const read = shot({ readAt: AT })
export const noPlace = shot({ body: 'HTTP · message → acme.example\nHello Ann', actions: [] })
export const editing = shot({ interact: (frame) => button(frame, 'Edit').click() })
export const always = shot({
  interact: (frame) => frame.querySelector<HTMLElement>('[role="checkbox"]')?.click()
})
export const threadPicked = shot({
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[role="checkbox"]')?.click()
    button(frame, 'Which days does the report cover?').click()
  }
})
export const workPicked = shot({ interact: (frame) => button(frame, 'Store checkout').click() })
export const busy = shot({ interact: (frame) => button(frame, 'Approve').click() })
export const failed = shot({
  decide: () => Promise.resolve(false),
  interact: (frame) => button(frame, 'Approve').click()
})
export const moved = shot({ interact: heldClick })
export const toast = shot({ toast: true })
export const toastMoved = shot({ toast: true, interact: heldClick })
export const toSlack = shot({
  options: { ...nothing, move: { to: 'slack', task: null } }
})
export const wrongRoom = shot({
  options: nothing,
  body: 'Slack · send message → #acme-hub · from docs\nHello Ann',
  spaces: [
    {
      slug: 'acme',
      name: 'Acme',
      color: '#3b82f6',
      projects: ['docs'],
      repoIds: [],
      messenger: 'telegram',
      tasks: 'clickup'
    }
  ]
})
