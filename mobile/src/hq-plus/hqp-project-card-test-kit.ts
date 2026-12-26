// Custom build (hq-send-to-project): a made-up incoming card that two projects may take, for the tests.
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqIntakeBellItem, type HqIntake } from '../../../src/shared/hq-slack-intake'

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
