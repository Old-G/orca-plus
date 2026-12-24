// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HQ_JOURNAL_KIND } from '../../../../../shared/hq-journal'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { HqPlusActivityLog } from './HqPlusActivityLog'
import { hqPlusActivityRows } from '../../../../../shared/hq-plus-activity'

afterEach(cleanup)

const where = { room: '_all', project: null, address: null, sessionId: null }
const router = (id: string, at: number, title: string, over: object = {}): HqPlusLogItem =>
  ({
    ...where,
    kind: 'line',
    id,
    at,
    tone: 'system',
    title,
    journalKind: HQ_JOURNAL_KIND.routerOutcome,
    ...over
  }) as HqPlusLogItem
const approve = (id: string, at: number, action: string, title: string): HqPlusLogItem =>
  ({
    ...where,
    kind: 'card',
    id,
    at: 1,
    type: 'approve',
    title,
    body: null,
    report: null,
    open: false,
    done: { by: 'action', action, at },
    entry: null,
    inbox: null
  }) as HqPlusLogItem

const items: HqPlusLogItem[] = [
  router('r1', 100, 'Ann: fix the invoice → Invoice chat', { project: 'Acme', sessionId: 's1' }),
  { ...where, kind: 'line', id: 'x', at: 150, tone: 'agent', title: 'a chat finished' },
  approve('a1', 300, 'approve', 'To Bob: ready on Friday'),
  approve('a2', 250, 'reject', 'To Bob: skip it'),
  router('r2', 200, 'Ann replied → Billing chat (Acme)', { project: 'Acme', sessionId: 's2' })
]

it('lists router lines and Approve sends only, newest first', () => {
  const rows = hqPlusActivityRows(items)
  // a rejected Approve (a2) sent nothing, so it is left out
  expect(rows.map((row) => row.id)).toEqual(['a1', 'r2', 'r1'])
  expect(rows.map((row) => row.mark)).toEqual(['✅', '👾', '👾'])
})

it('shows no chat target for a 🆕 line that has no session yet', () => {
  const rows = hqPlusActivityRows([router('n1', 5, 'Ann: x → new chat', { sessionId: 'new' })])
  expect(rows[0].sessionId).toBeNull()
})

it('keeps the newest rows when there are more than the limit', () => {
  const many = Array.from({ length: 70 }, (_, index) => router(`m${index}`, index, `line ${index}`))
  const rows = hqPlusActivityRows(many)
  expect(rows).toHaveLength(60)
  expect(rows[0].id).toBe('m69')
})

it('draws the lines, adds the project once and opens the chat on click', () => {
  const open = vi.fn()
  render(
    <HqPlusActivityLog items={items} openChat={(sessionId) => (sessionId === 's1' ? open : null)} />
  )
  expect(screen.getByText('Ann: fix the invoice → Invoice chat (Acme)')).toBeInTheDocument()
  // the router already named the project in this one
  expect(screen.getByText('Ann replied → Billing chat (Acme)')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Ann: fix the invoice → Invoice chat (Acme)'))
  expect(open).toHaveBeenCalledTimes(1)
  // a line whose chat is gone does not click
  expect(screen.getByText('Ann replied → Billing chat (Acme)').closest('button')).toBeDisabled()
})

it('says there is nothing yet when no action happened', () => {
  render(<HqPlusActivityLog items={[]} openChat={() => null} />)
  expect(screen.getByText('nothing yet')).toBeInTheDocument()
})

it('opens the Router from a line that went nowhere', () => {
  const router2 = vi.fn()
  render(
    <HqPlusActivityLog
      items={[router('z1', 9, 'не ушло (отменено): To work: Bob')]}
      openChat={() => null}
      openRouter={router2}
    />
  )
  fireEvent.click(screen.getByText('не ушло (отменено): To work: Bob'))
  expect(router2).toHaveBeenCalledTimes(1)
  expect(screen.getByText('router ›')).toBeInTheDocument()
})

it('an Approve line reveals the message it sent, not the card title', () => {
  const card = {
    ...approve('a3', 400, 'approve', 'Approve: reply to Bob'),
    entry: { body: 'Hi,\nThe March invoice is ready for you' }
  } as HqPlusLogItem
  expect(hqPlusActivityRows([card])[0].reveal).toBe('The March invoice is ready for you')
  const bold = {
    ...approve('a4', 400, 'approve', 'Approve: x'),
    entry: { body: '> **Release is ready** for `v2`' }
  } as HqPlusLogItem
  // the chat draws Markdown, so its marks are not searched for
  expect(hqPlusActivityRows([bold])[0].reveal).toBe('Release is ready for v2')
  const linked = {
    ...approve('a5', 400, 'approve', 'Approve: x'),
    entry: { body: 'See [the notes](https://example.com) and *mind* it' }
  } as HqPlusLogItem
  expect(hqPlusActivityRows([linked])[0].reveal).toBe('See the notes and mind it')
  const fenced = {
    ...approve('a6', 400, 'approve', 'Approve: x'),
    entry: { body: '```typescript\nconst ready = true // ship it' }
  } as HqPlusLogItem
  expect(hqPlusActivityRows([fenced])[0].reveal).toBe('const ready = true // ship it')
  const inline = {
    ...approve('a7', 400, 'approve', 'Approve: x'),
    entry: { body: '```release-ready```' }
  } as HqPlusLogItem
  // three ticks on one line are inline code, drawn without them (Codex 03.12)
  expect(hqPlusActivityRows([inline])[0].reveal).toBe('release-ready')
  const tilde = {
    ...approve('a8', 400, 'approve', 'Approve: x'),
    entry: { body: '```\n~~~literal line in code\n```' }
  } as HqPlusLogItem
  // a tilde line inside a backtick block is code, not a fence
  expect(hqPlusActivityRows([tilde])[0].reveal).toBe('~~~literal line in code')
  // a router line shows its own words
  expect(hqPlusActivityRows([items[0]])[0].reveal).toBeNull()
})
