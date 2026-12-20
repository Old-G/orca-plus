import { expect, it } from 'vitest'
import type {
  IncomingReview,
  IncomingReviewResult,
  IncomingTarget
} from '../../../../../shared/hq-incoming-review'
import { IncomingCard, incomingDraft, canPreview, incomingLink } from './incoming-review'

const target: IncomingTarget = {
  id: 'allowed',
  workId: 'work',
  project: 'Exhibit',
  room: 'local',
  label: 'Stands',
  work: 'Installation',
  kind: 'chat',
  why: 'Asked here'
}
const review: IncomingReview = {
  itemId: 'card',
  revision: 'a'.repeat(64),
  source: 'slack',
  author: 'Taylor',
  original: 'Friday',
  link: null,
  question: 'When?',
  questionLink: null,
  work: 'Installation',
  room: 'local',
  summary: 'Friday',
  reasons: [],
  evidence: [],
  blockers: [],
  targets: [target],
  suggested: 'allowed',
  next: 'Check the schedule',
  body: 'Friday',
  canSkip: true,
  state: 'open'
}
const inspected = async (): Promise<IncomingReviewResult> => ({ kind: 'review', review })
const packet = (): IncomingReviewResult => ({
  kind: 'preview',
  target,
  token: 'b'.repeat(64),
  packet: 'Friday',
  expires: Date.now() + 60000
})

it('invalidates an in-flight or previously displayed packet on edits and keeps corrections across reinspection', async () => {
  const card = new IncomingCard('card')
  await card.run('inspect', inspected)
  const preview = card.run('preview', async () => packet())
  card.change({ body: 'Friday morning', note: 'Verify' })
  await preview
  expect(card.current().preview).toBeUndefined()
  await card.run('preview', async () => packet())
  const prior = card.current()
  expect(prior.preview?.packet).toBe('Friday')
  card.change({ target: 'outside' })
  expect(canPreview(card.current())).toBe(false)
  await card.run('inspect', async () => ({
    kind: 'review',
    review: { ...review, revision: 'c'.repeat(64) }
  }))
  expect(card.current().compare).toBe(true)
  expect(incomingDraft(card.current())).toEqual({
    body: 'Friday morning',
    note: 'Verify',
    target: 'outside'
  })
  card.reconcile(true)
  card.change({ target: 'allowed' })
  await card.run('preview', async () => packet())
  const current = card.current()
  await card.run('confirm', async () => ({ kind: 'accepted', message: '' }), prior)
  expect(card.current()).toBe(current)
})

it('allows only a receipt check after a lost confirmation, including across a remount', async () => {
  const card = new IncomingCard('card')
  await card.run('inspect', inspected)
  await card.run('preview', async () => packet())
  const first = card.run('confirm', async () => {
    throw new Error('Connection lost')
  })
  card.invalidate()
  await card.run('confirm', async () => ({ kind: 'accepted', message: '' }))
  await first
  expect(card.current().outcome).toEqual('unknown')
  await card.run('inspect', inspected)
  await card.run('skip', async () => ({ kind: 'skipped', message: '' }))
  expect(card.current().outcome).toEqual('unknown')
  expect(canPreview(card.current())).toBe(false)
  await card.run('status', async () => ({ kind: 'accepted', message: '' }))
  expect(card.current().outcome).toEqual('accepted')
})

it('does not trust a changed destination or an expired preview', async () => {
  const card = new IncomingCard('card')
  await card.run('inspect', inspected)
  await card.run('preview', async () => ({
    kind: 'preview',
    packet: 'Friday',
    token: 'c'.repeat(64),
    target: { ...target, room: 'other' },
    expires: Date.now() + 10000
  }))
  expect(card.current().preview).toBeUndefined()
  await card.run('inspect', inspected)
  await card.run('preview', async () => ({
    kind: 'preview',
    target,
    packet: 'Friday',
    token: 'c'.repeat(64),
    expires: 1
  }))
  expect(card.current().preview).toBeUndefined()
})

it('only exposes evidence links for known service hosts', () => {
  expect(incomingLink('https://demo.slack.com/archives/C1')).toBe(
    'https://demo.slack.com/archives/C1'
  )
  expect(incomingLink('https://slack.com.example.invalid/archives/C1')).toBeNull()
  expect(incomingLink('https://demo@slack.com/archives/C1')).toBeNull()
  expect(incomingLink('javascript:alert(1)')).toBeNull()
})

it.each([
  ['unknown', 'changed'],
  ['queued', 'rejected']
] as const)(
  'rechecks a %s receipt after %s before allowing a new decision',
  async (state, kind) => {
    const card = new IncomingCard('card')
    await card.run('inspect', inspected)
    card.change({ body: 'Keep this correction' })
    await card.run('inspect', async () => ({
      kind: 'review',
      review: { ...review, state, canSkip: false, targets: [] }
    }))
    await card.run('status', async (input) => {
      if (input.type === 'status') {
        return { kind, message: 'Check the original' }
      }
      if (input.type === 'inspect' && input.itemId === 'card') {
        return { kind: 'review', review: { ...review, revision: 'd'.repeat(64) } }
      }
      throw new Error('Only reads are allowed')
    })
    expect(card.current().outcome).toBeUndefined()
    expect(card.current().review?.revision).toBe('d'.repeat(64))
    expect(card.current().compare).toBe(true)
    expect(card.current().preview).toBeUndefined()
    expect(incomingDraft(card.current()).body).toBe('Keep this correction')
    expect(canPreview(card.current())).toBe(false)
    card.reconcile(true)
    expect(canPreview(card.current())).toBe(true)
    expect(card.current().review?.canSkip).toBe(true)
  }
)

it('keeps a pending delivery locked when reinspection still finds an operation', async () => {
  const card = new IncomingCard('card')
  const pending: IncomingReview = { ...review, state: 'unknown', canSkip: false, targets: [] }
  await card.run('inspect', async () => ({ kind: 'review', review: pending }))
  await card.run('status', async (input) =>
    input.type === 'status'
      ? { kind: 'rejected', message: 'Receipt refused' }
      : { kind: 'review', review: { ...pending, state: 'queued' } }
  )
  expect(card.current().outcome).toBe('queued')
  expect(card.current().review?.canSkip).toBe(false)
  expect(canPreview(card.current())).toBe(false)
})
