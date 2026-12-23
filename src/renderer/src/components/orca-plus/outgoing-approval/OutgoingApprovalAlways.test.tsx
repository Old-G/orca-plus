// @vitest-environment happy-dom
// Custom build (HX T2c): the «Always for this» box on an approval card.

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

let options: OutgoingApprovalOptions
vi.mock('./use-outgoing-approval-options', () => ({
  useOutgoingApprovalOptions: () => options
}))

const openUrl = vi.fn((..._args: unknown[]) => Promise.resolve())

const item: PulseInboxItem = {
  id: 'inbox-1',
  kind: 'decision',
  title: 'Approve an outgoing action',
  body: 'Slack · send message → #acme-hub · in a thread · from «Docs»\nYes, read access until Friday.',
  urgency: 'urgent',
  refKind: 'outgoing-approval',
  refId: 'draft-1',
  actions: [],
  dedupeKey: null,
  createdAt: Date.now(),
  readAt: null,
  doneAt: null,
  doneAction: null
}

const decide = vi.fn((..._args: unknown[]) => Promise.resolve(true))

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { outgoingApproval: { decide }, shell: { openUrl } }
  })
})
afterEach(() => {
  cleanup()
  decide.mockClear()
})

const base: OutgoingApprovalOptions = { footer: null, move: null, threads: [], source: null }

it('offers «Always for this» with the addressee by name and sends it with Approve', () => {
  options = { ...base, always: { targetName: 'DM with Ann' } }
  render(<OutgoingApprovalDecision item={item} />)
  expect(screen.getByText(/DM with Ann/)).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('Always for this (30 days)'))
  fireEvent.click(screen.getByText('Approve'))
  expect(decide).toHaveBeenCalledWith('draft-1', 'approved', undefined, {
    footer: true,
    always: true
  })
})

it('has no «Always» box when main offers none, and Approve sends without it', () => {
  options = { ...base, always: null }
  render(<OutgoingApprovalDecision item={item} />)
  expect(screen.queryByLabelText('Always for this (30 days)')).toBeNull()
  fireEvent.click(screen.getByText('Approve'))
  expect(decide).toHaveBeenCalledWith('draft-1', 'approved', undefined, { footer: true })
})
