// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'

const start = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>())
vi.mock('../hq/hq-ask-chat', async (original) => ({
  ...(await original<object>()),
  startHqChatWithPrompt: start,
  startHqReportDecisions: start
}))

import { HqPlusCardView } from './HqPlusCard'
import { answerHqCardOnce } from './hq-card-settling'
import { sendHqPlusReport } from './hq-plus-actions'

const settleAgentDraft = vi.fn(async () => {})
const markDone = vi.fn(async () => {})

function draft(id: string): HqPlusCard {
  return {
    kind: 'card',
    id,
    type: 'approve',
    open: true,
    at: 1,
    room: null,
    project: 'acme',
    address: null,
    sessionId: null,
    title: 'Approve: message → #acme',
    body: 'Hello, Ann',
    done: null,
    job: null,
    entry: { source: 'agent', status: 'open', links: [], refKind: 'draft', refId: 'draft-1' },
    inbox: null,
    report: null
  } as unknown as HqPlusCard
}

const view = (card: HqPlusCard): React.JSX.Element => (
  <HqPlusCardView
    card={card}
    look={hqPlusLook(card)}
    flash={false}
    hqPath="/Users/me/HQ"
    hqWorktreeId="wt-hq"
    when="12:00"
    threadLabel={null}
    onThread={null}
    chat={null}
    onOpenChat={null}
    onOpenLink={() => {}}
    onOpenReport={() => {}}
    onNotNow={null}
    onChanged={() => {}}
    expanded
    onExpand={() => {}}
    onToWork={null}
  />
)

beforeEach(() => {
  start.mockReset()
  settleAgentDraft.mockClear()
  markDone.mockClear()
  vi.stubGlobal('api', {
    ...window.api,
    outgoingApproval: { settleAgentDraft, phoneDraftSending: async () => false },
    pulseBell: { markDone, list: async () => [] }
  })
})
afterEach(cleanup)

it('Send via HQ starts one chat for one draft and closes the card only once the chat has the text', async () => {
  let deliver = (_got: boolean): void => {}
  start.mockResolvedValue({ ok: true, delivered: new Promise((resolve) => (deliver = resolve)) })
  // The same card in two places, as the feed and a popup, or the Mac and the phone's press.
  render(
    <>
      {view(draft('journal:1'))}
      {view(draft('journal:1'))}
    </>
  )
  const [first, second] = screen.getAllByRole('button', { name: 'Send via HQ' })
  await act(async () => void fireEvent.click(first))
  await act(async () => void fireEvent.click(second))
  expect(start).toHaveBeenCalledTimes(1)
  expect(await answerHqCardOnce('journal:1', async () => ({ ok: true }))).toEqual({
    ok: false,
    message: expect.stringMatching(/already/)
  })
  expect(settleAgentDraft).not.toHaveBeenCalled()
  await act(async () => deliver(true))
  expect(settleAgentDraft).toHaveBeenCalledExactlyOnceWith('draft-1', 'approved')
})

it('a chat that opened without the text keeps the draft and the report on the board', async () => {
  start.mockResolvedValue({ ok: true, delivered: Promise.resolve(false) })
  render(view(draft('journal:2')))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send via HQ' })))
  expect(screen.getByText(/has not confirmed/)).toBeTruthy()
  expect(settleAgentDraft).not.toHaveBeenCalled()
  const report = {
    ...draft('inbox:r1'),
    type: 'report',
    inbox: { id: 'r1', kind: 'hq-report', refId: 'updates/x.md' }
  } as unknown as HqPlusCard
  expect(await sendHqPlusReport(report, '1 yes', 'wt-hq', 'review')).toEqual({
    ok: false,
    message: expect.stringMatching(/has not confirmed/)
  })
  expect(markDone).not.toHaveBeenCalled()
})
