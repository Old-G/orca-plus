import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'

const run = vi.hoisted(() => vi.fn())

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../transport/rpc/rpc-operation', () => ({
  runRpcOperation: run,
  defineRpcOperation: (definition: { name: string }) => definition
}))

import { hqJoinDm } from '../../../src/shared/hq-dm-burst-parts'
import { hqIntakeBellItem, type HqIntake } from '../../../src/shared/hq-slack-intake'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileHqInboxTab } from './MobileHqInboxTab'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runRpcOperation is mocked; the client is never used.
const client = { onStateChange: () => () => {} } as unknown as RpcClient

const AT = 1_800_000_000_000
const line = (n: number, text: string): HqIntake => ({
  channel: 'D100',
  ts: `${AT / 1000 + n}.000100`,
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text,
  links: [],
  files: [],
  permalink: null,
  at: AT + n * 1000,
  via: 'mention',
  directRequest: true,
  repoId: null,
  project: null,
  summary: ''
})

async function linesOf(intake: HqIntake): Promise<unknown> {
  const bell = hqIntakeBellItem(intake)
  run.mockResolvedValue([
    {
      id: 'a',
      kind: bell.kind,
      title: 'Ann wrote',
      body: bell.body ?? null,
      urgency: 'urgent',
      refKind: bell.refKind ?? null,
      refId: bell.refId ?? null,
      actions: [],
      dedupeKey: 'slack:a',
      createdAt: AT,
      readAt: null,
      doneAt: null,
      doneAction: null
    }
  ])
  let renderer: ReactTestRenderer | null = null
  await act(async () => {
    renderer = create(createElement(MobileHqInboxTab, { client, onNotice: vi.fn() }))
  })
  const shown = renderer!.root.findAll(
    (node) => String(node.type) === 'Text' && node.props.children === bell.body
  )
  expect(shown).toHaveLength(1)
  expect(bell.body).toContain(intake.text)
  return shown[0].props.numberOfLines
}

it('a card with a request that joined it is never cut on the phone', async () => {
  const asked = { ...line(9, 'Please also send the box to the store?'), joined: true as const }
  expect(await linesOf(line(0, 'Can you check the label?'))).toBe(3)
  expect(await linesOf(hqJoinDm([line(0, 'The box is blue. '.repeat(20)), asked]))).toBeUndefined()
})
