import { expect, it } from 'vitest'
import { hqRouteNewMark } from '../../shared/hq-router'
import { hqIntakeBellItem, hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const TEXT = 'Action items:\n- Ann - the export'
const marked: HqIntakeDraft = {
  channel: 'C0ACME',
  ts: '1792630000.000100',
  threadTs: null,
  author: 'Bob',
  authorSlackId: 'UBOB',
  venue: 'channel',
  text: TEXT,
  links: [],
  files: [],
  permalink: null,
  at: 1792630000000
}

it.each([
  ['the same words keep', TEXT, ['Ann - the export']],
  ['an edit in Slack drops', 'Action items:\n- Bob - the export', undefined]
])('a 👾 on a meeting summary: %s the tasks of its mention card', async (_, text, tasks) => {
  const saved = hqIntakeBellItem({
    ...marked,
    via: 'mention',
    directRequest: true,
    ownerTasks: ['Ann - the export'],
    repoId: null,
    project: null,
    summary: ''
  })
  const synced: PulseBellInput[] = []
  await pollHqSlackIntake({
    read: async (run) =>
      run({
        marked: async () => ({ drafts: [{ ...marked, text }], complete: true }),
        mentioned: async () => []
      }),
    raised: () => new Map([[hqIntakeKey(marked), saved.refId ?? null]]),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    route: async () => ({ ...hqRouteNewMark(), how: 'model', auto: false }),
    sync: (_kind, items) => void synced.push(...items),
    now: () => marked.at + 1000
  })
  const card = readHqIntake(synced[0]?.refId ?? null)
  expect(card?.text).toBe(text)
  expect(card?.ownerTasks).toEqual(tasks)
})
