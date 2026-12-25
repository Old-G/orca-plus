import { expect, it } from 'vitest'
import { hqRouteNewMark } from '../../shared/hq-router'
import { hqIntakeBellItem, hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const marked: HqIntakeDraft = {
  channel: 'C0ACME',
  ts: '1792630000.000100',
  threadTs: null,
  author: 'Bob',
  authorSlackId: 'UBOB',
  venue: 'channel',
  text: 'Action items:\n- Ann - the export\n- Ann - the call',
  links: [],
  files: [],
  permalink: null,
  at: 1792630000000
}

it('a 👾 on an edited meeting summary takes the tasks as they are now, not its mention card’s', async () => {
  const saved = hqIntakeBellItem({
    ...marked,
    via: 'mention',
    directRequest: true,
    ownerTasks: ['Ann - the export', 'Ann - the call'],
    repoId: null,
    project: null,
    summary: ''
  })
  const synced: PulseBellInput[] = []
  const now = { ...marked, text: 'Edited', ownerTasks: ['Ann - the call'] }
  await pollHqSlackIntake({
    read: async (run) =>
      run({
        marked: async () => ({ drafts: [now], complete: true }),
        mentioned: async () => []
      }),
    raised: () => new Map([[hqIntakeKey(marked), saved.refId ?? null]]),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    route: async () => ({ ...hqRouteNewMark(), how: 'model', auto: false }),
    sync: (_kind, items) => void synced.push(...items),
    now: () => marked.at + 1000
  })
  expect(readHqIntake(synced[0]?.refId ?? null)).toMatchObject({
    text: 'Edited',
    ownerTasks: ['Ann - the call']
  })
})
