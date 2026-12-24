// @vitest-environment happy-dom
// What a held call's card hands to main for each button: the wrong words or place here reach a person.

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type { OutgoingApprovalOptions } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import { OutgoingApprovalDecision } from './OutgoingApprovalCard'

vi.mock('../hq/use-hq-spaces', () => ({
  useHqSpaces: () => ({ spaces: [], stripeOf: () => null }),
  hqSpaceStripeStyle: () => undefined
}))
const options: OutgoingApprovalOptions = {
  move: { to: 'clickup', task: { id: 'TASK-1', name: 'A task', url: 'https://acme.example/t1' } },
  threads: [{ ts: '1700000000.000100', said: 'Which days?', at: 0 }],
  work: {
    current: 'work-one',
    suggested: false,
    choices: [
      { id: 'work-one', title: 'Returns', why: 'same channel' },
      { id: 'work-two', title: 'Checkout', why: 'same person' }
    ]
  },
  always: { targetName: 'DM with Ann' }
}
vi.mock('./use-outgoing-approval-options', () => ({ useOutgoingApprovalOptions: () => options }))

const decide = vi.fn((..._args: unknown[]) => Promise.resolve(true))
let made = 0

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { outgoingApproval: { decide } }
  })
  made += 1
  const item: PulseInboxItem = {
    id: `inbox-${made}`,
    kind: 'decision',
    title: 'Approve an outgoing action',
    body: 'Slack · send message → #acme-hub · from «Docs»\nHello Ann',
    urgency: 'urgent',
    refKind: 'outgoing-approval',
    refId: 'draft-1',
    actions: [{ id: 'edit', label: 'Edit' }],
    dedupeKey: null,
    createdAt: 0,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
  render(<OutgoingApprovalDecision item={item} />)
})
afterEach(() => {
  cleanup()
  decide.mockClear()
})

const press = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}
const field = (): HTMLElement => screen.getByLabelText('Text to send')
const type = (value: string): void => {
  fireEvent.change(field(), { target: { value } })
}

it('a picked thread and work go with Approve, and «Always» does not', () => {
  fireEvent.click(screen.getByLabelText('Always for this (30 days)'))
  press('Which days?')
  press('Checkout')
  press('Approve')
  expect(decide.mock.calls).toEqual([
    ['draft-1', 'approved', undefined, { threadTs: '1700000000.000100', workId: 'work-two' }]
  ])
})

it('the text field stays the same one while it is typed in, and its text is what is sent', () => {
  press('Edit')
  const before = field()
  type('Hello Ann, one')
  type('Hello Ann, two')
  expect(field()).toBe(before)
  press('Send edited')
  expect(decide.mock.calls).toEqual([['draft-1', 'edited', 'Hello Ann, two', {}]])
})

it('a move to the task takes the edited text along', () => {
  press('Edit')
  type('Hello from the task')
  press('Ask in TASK-1 instead')
  expect(decide.mock.calls).toEqual([
    ['draft-1', 'edited', 'Hello from the task', { moveTo: 'clickup' }]
  ])
})

it('Reject after a cancelled edit sends no text', () => {
  press('Edit')
  type('Never mind')
  press('Cancel')
  press('Reject')
  expect(decide.mock.calls).toEqual([['draft-1', 'rejected', undefined, {}]])
})
