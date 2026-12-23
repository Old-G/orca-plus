import { it, expect } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { readHqIntake } from '../../shared/hq-slack-intake'
import { bindIncomingHold, incomingKeys } from './hq-incoming-hold'
import { reviewExternalSignal } from './hq-incoming-cards'
import { bindHqRouterMode } from './hq-router-mode'

it.each([
  ['clickup', 'comment:42', 'https://app.clickup.com/t/task?comment=42'],
  ['gitlab', 'note:42', 'https://gitlab.com/example/sample/-/merge_requests/7#note_42']
] as const)(
  'keeps one %s review when the reader wakes after twelve hours and the mode changes',
  (provider, ts, link) => {
    const db = new PulseDb(':memory:')
    let manual = true
    const now = 1800000000000
    const msg = {
      key: provider,
      ts,
      link,
      at: now - 13 * 3600000,
      author: 'Peer',
      authorId: '42',
      text: 'Ready',
      fromOwner: false,
      forOwner: true,
      project: 'sample',
      title: 'Example',
      reader: 'fixture'
    }
    const receive = () =>
      reviewExternalSignal(
        {
          pulseIntake: () => db.intake,
          pulseListWaitingReplyClaims: () => [],
          pulseListInbox: (includeDone, filter) => db.listInbox({ ...filter, includeDone }),
          pulseAddInboxItem: (input) => db.addInboxItem(input),
          pulseSetInboxCard: (id, patch) => db.setInboxCard(id, patch)
        },
        msg,
        { sourceAccount: 'one' },
        now
      )
    try {
      bindIncomingHold({ active: () => manual, held: db.intake.reviews.held })
      expect(receive()).toBe(true)
      manual = false
      expect(receive()).toBe(true)
      const [item] = db.listInbox()
      expect(db.listInbox()).toHaveLength(1)
      expect(isIncomingReview(item)).toBe(true)
      expect(
        db.intake.reviews.claim(
          { item, keys: incomingKeys(item), operation: 'resolved', provider, changes: 0 },
          true
        )
      ).toBe(true)
      expect(receive()).toBe(true)
      expect(db.listInbox()).toHaveLength(0)
    } finally {
      bindIncomingHold(undefined)
      db.close()
    }
  }
)

it('a card held while the mode was unreadable stays by hand when its text is edited', () => {
  const db = new PulseDb(':memory:')
  const now = 1800000000000
  const receive = (text: string) =>
    reviewExternalSignal(
      {
        pulseIntake: () => db.intake,
        pulseListWaitingReplyClaims: () => [],
        pulseListInbox: (includeDone, filter) => db.listInbox({ ...filter, includeDone }),
        pulseAddInboxItem: (input) => db.addInboxItem(input),
        pulseSetInboxCard: (id, patch) => db.setInboxCard(id, patch)
      },
      {
        key: 'clickup',
        ts: 'comment:42',
        link: 'https://app.clickup.com/t/task?comment=42',
        at: now,
        author: 'Peer',
        authorId: '42',
        text,
        fromOwner: false,
        forOwner: true,
        project: 'sample',
        title: 'Example',
        reader: 'fixture'
      },
      { sourceAccount: 'one' },
      now
    )
  try {
    bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
    bindHqRouterMode(() => {
      throw new Error('settings are gone')
    })
    receive('Ready')
    bindHqRouterMode(() => ({ hqRouterMode: 'auto', hqRouterModeAt: 1 }))
    receive('Ready, and one more')
    const card = readHqIntake(db.listInbox()[0]?.refId ?? null)
    expect(card).toMatchObject({ text: 'Ready, and one more', byHand: true })
  } finally {
    bindHqRouterMode(null)
    bindIncomingHold(undefined)
    db.close()
  }
})
