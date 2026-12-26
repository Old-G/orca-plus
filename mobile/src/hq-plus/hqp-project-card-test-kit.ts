// Custom build (hq-send-to-project): a made-up incoming card that two projects may take, for the tests.
import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { expect, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqIntakeBellItem, type HqIntake } from '../../../src/shared/hq-slack-intake'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import type { HqpCardSettling } from './hqp-card-settling'
import { MobileHqPlusCard } from './MobileHqPlusCard'

export const NOW = 1_800_000_000_000
export const project = (slug: string, name: string) => ({
  slug,
  name,
  repoId: `r-${slug}`,
  share: null
})
export const PROJECTS = [project('acme-store', 'Acme store'), project('docs', 'Docs')]

const intakeOf = (over: Record<string, unknown> = {}) =>
  ({
    channel: 'C1',
    ts: '1800000000.000100',
    threadTs: null,
    author: 'Ann',
    authorSlackId: null,
    venue: 'channel',
    text: 'The price on the page is wrong',
    summary: 'The price on the page is wrong',
    links: [],
    files: [],
    permalink: null,
    at: NOW,
    route: {
      target: 'new',
      targetTitle: null,
      repoId: null,
      project: null,
      level: 'chat',
      how: 'model',
      why: 'names the store',
      auto: false,
      alternatives: [],
      confidence: null,
      model: null,
      projects: PROJECTS
    },
    ...over
  }) as unknown as HqIntake

export const cardOf = (over: Record<string, unknown> = {}, inbox: Record<string, unknown> = {}) => {
  const item = hqIntakeBellItem(intakeOf(over))
  return {
    kind: 'card',
    id: 'inbox:b1',
    at: NOW,
    room: 'acme',
    project: null,
    address: null,
    sessionId: null,
    type: 'bell',
    title: item.title,
    body: item.body,
    open: true,
    done: null,
    job: null,
    report: null,
    entry: null,
    inbox: {
      ...item,
      id: 'b1',
      createdAt: NOW,
      readAt: null,
      doneAt: null,
      doneAction: null,
      ...inbox
    }
  } as unknown as HqPlusCard
}

export const words = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(words).join('')
export const buttons = (tree: ReactTestRenderer) =>
  tree.root.findAll((node) => node.type === 'button' && node.props.className === 'hqp-opt')
export const labels = (tree: ReactTestRenderer) => buttons(tree).map(words)
export const button = (tree: ReactTestRenderer, label: string) =>
  buttons(tree).find((node) => words(node) === label)!

export const part = (slug: string, name: string, state: string, more: object = {}) => ({
  slug,
  name,
  state,
  ...(state === 'stopped' ? { error: 'Its lead gave it back.' } : {}),
  ...more
})
export const out = (store: string, docs: string, more: object = {}) => ({
  state: 'parts',
  parts: [part('acme-store', 'Acme store', store), part('docs', 'Docs', docs, more)]
})

export type Call = {
  method: string
  params: Record<string, unknown>
  options?: SendRequestOptions
}

/** A Mac that says what `answer` returns; `{ refused }` is an error reply. */
export const stubMac = (
  answer: (call: Call) => Promise<unknown>,
  link: () => 'connected' | 'reconnecting'
): RpcClient =>
  ({
    getState: link,
    onStateChange: () => () => {},
    sendRequest: async (
      method: string,
      params: Record<string, unknown>,
      options?: SendRequestOptions
    ) => {
      const said = await answer({ method, params, options })
      return said && typeof said === 'object' && 'refused' in said
        ? { id: '1', ok: false, error: said.refused }
        : { id: '1', ok: true, result: said }
    }
  }) as unknown as RpcClient

export const cardElement = (
  card: HqPlusCard,
  ctx: {
    client: RpcClient
    settling: HqpCardSettling
    openChat: () => void
    onChanged: () => void
  }
) =>
  createElement(MobileHqPlusCard, {
    key: card.id,
    card,
    flash: false,
    bare: true,
    ctx: {
      ...ctx,
      hqPath: null,
      chatOf: (id: string | null) => (id === 's1' ? { title: 'Store lead' } : null) as never,
      colorOf: () => null,
      openLink: () => {},
      openReport: () => {}
    }
  })

/** The link broke before the answer came. */
export const lost = (): never => {
  throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
}

export const TAKEN = { project: 'acme-store', sessionId: 's1', started: false }
export const WAITING = { state: 'waiting', project: 'acme-store', note: 'It is on its way.' }
export const refusal = (code: string, message: string) => ({ refused: { code, message } })
export const SPLIT = cardOf({ deliveryPending: true })

export const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

export const press = (tree: ReactTestRenderer, label: string, times = 1) =>
  act(async () => {
    const { disabled, onClick } = button(tree, label).props
    expect(disabled, label).not.toBe(true)
    for (let n = 0; n < times; n++) {
      onClick({ detail: 1 })
    }
  })

export const mark = async (tree: ReactTestRenderer, ...names: string[]) => {
  await press(tree, 'several…')
  for (const name of names) {
    await press(tree, `→ ${name}`)
  }
}
export const sendBoth = async (tree: ReactTestRenderer) => {
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
}
