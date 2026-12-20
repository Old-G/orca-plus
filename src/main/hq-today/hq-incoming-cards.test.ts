import { it, expect } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { bindIncomingHold, incomingKeys } from './hq-incoming-hold'
import { reviewExternalSignal } from './hq-incoming-cards'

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
