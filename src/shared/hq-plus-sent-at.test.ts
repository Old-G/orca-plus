import { expect, it } from 'vitest'
import { hqJoinDm } from './hq-dm-burst-parts'
import { hqPlusSentAt } from './hq-plus-log'
import { HQ_INTAKE_KIND, hqIntakeBellItem, type HqIntake } from './hq-slack-intake'

it('a request that joined a card moves its time in the old view, small talk does not', () => {
  const T0 = 1_800_000_000_000
  const said = (n: number, text: string): HqIntake => ({
    channel: 'D1',
    ts: `${T0 / 1000 + n}.000000`,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm',
    text,
    links: [],
    files: [],
    permalink: null,
    at: T0 + n * 1000,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: ''
  })
  const sentAt = (text: string): number | null =>
    hqPlusSentAt({
      id: 'a',
      kind: HQ_INTAKE_KIND,
      title: 'Ann',
      body: null,
      urgency: 'urgent',
      refKind: null,
      refId:
        hqIntakeBellItem(
          hqJoinDm([
            said(0, 'Can you check the label?'),
            { ...said(600, text), joined: true as const }
          ])
        ).refId ?? null,
      actions: [],
      dedupeKey: null,
      createdAt: T0,
      readAt: null,
      doneAt: null,
      doneAction: null
    })
  expect(sentAt('Please send the box to the store?')).toBe(T0 + 600_000)
  expect(sentAt('thanks, you are the best')).toBe(T0)
})
