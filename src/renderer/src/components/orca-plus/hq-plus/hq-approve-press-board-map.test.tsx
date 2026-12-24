// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'

vi.mock('../hq/use-hq-spaces', () => ({
  useHqSpaces: () => ({ spaces: [], stripeOf: () => null }),
  hqSpaceStripeStyle: () => undefined
}))
vi.mock('../outgoing-approval/use-outgoing-approval-options', () => ({
  useOutgoingApprovalOptions: () => ({ move: null, threads: [] })
}))

import { HqPlusBoardColumn } from './HqPlusBoardDock'
import { HqPlusMapDock } from './HqPlusMapDock'
import { HqPlusProjectFeed } from './HqPlusProjectFeed'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'
import { hqPlusColumnSample } from './hq-plus-column-sample'

const NOW = Date.now()
const decide = vi.fn((..._args: unknown[]) => Promise.resolve(true))
const nothing = (): null => null

const { feed } = hqPlusColumnSample(NOW)
const acme = feed.cards.find((card) => card.slug === 'acme-app')!
const held = acme.approve[0].card as HqPlusCard

const hold = (draftId: string): void => {
  Object.assign(held, {
    open: true,
    inbox: {
      id: `inbox-${draftId}`,
      kind: 'outgoing-approval',
      title: 'Approve an outgoing action',
      body: 'Slack · DM · acme\nHello Ann',
      urgency: 'urgent',
      refKind: 'draft',
      refId: draftId,
      actions: [],
      dedupeKey: null,
      createdAt: NOW,
      readAt: null,
      doneAt: null,
      doneAction: null
    }
  })
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cards read only these.
const ctx = {
  now: NOW,
  flashId: null,
  queue: {},
  roomName: nothing,
  chatItem: nothing,
  closerOf: nothing,
  showChat: () => {},
  newChat: nothing,
  openInOrca: nothing,
  personName: nothing,
  waitsOf: () => [],
  log: {
    now: NOW,
    newKeys: '',
    selectedId: null,
    markSeen: () => {},
    onChanged: () => {},
    onSelect: () => {},
    setExpanded: () => {},
    openChat: nothing,
    roomColor: nothing,
    projectColor: nothing,
    chatOf: nothing,
    chatStatus: nothing,
    chatWaitsOn: nothing,
    closeChat: nothing,
    openPane: nothing,
    isOpenChat: () => false,
    isExpanded: () => false,
    isNew: () => false,
    tileOfRepo: () => ({ letters: 'AC', color: null })
  }
} as unknown as HqPlusProjectCardContext

beforeEach(() => {
  vi.stubGlobal('api', { outgoingApproval: { decide } })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  decide.mockClear()
  vi.unstubAllGlobals()
})

it('the Board shows a held message once, in its Approve block, and its button decides it', async () => {
  hold('draft-board')
  const { container } = render(
    <HqPlusBoardColumn
      activity={null}
      window={<HqPlusProjectFeed feed={feed} filter="all" onFilter={() => {}} ctx={ctx} />}
      dockFeed={feed}
      ctx={ctx}
    />
  )
  fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
  expect(container.querySelectorAll('.hqp-approve-host')).toHaveLength(1)
  const block = container.querySelector<HTMLElement>('[data-fold="approve"]')!
  fireEvent.click(within(block).getByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(decide).toHaveBeenCalledTimes(1))
  expect(decide.mock.calls[0].slice(0, 2)).toEqual(['draft-board', 'approved'])
})

it('the Map shows it in the picked project, and its button decides it', async () => {
  hold('draft-map')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a picked project reads only its slug.
  const model = { projects: [{ slug: 'acme-app', leaves: [] }] } as never
  render(
    <HqPlusMapDock
      pick={{ kind: 'project', slug: 'acme-app' }}
      model={model}
      itemById={new Map()}
      youItems={[]}
      showChat={() => {}}
      chats={[]}
      slugOfChat={() => ''}
      stateOfChat={() => ''}
      closerOf={nothing}
      ctx={ctx.log}
      queue={ctx.queue}
      waits={[]}
      projectCard={() => acme}
      projectCtx={ctx}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(decide).toHaveBeenCalledTimes(1))
  expect(decide.mock.calls[0].slice(0, 2)).toEqual(['draft-map', 'approved'])
})
