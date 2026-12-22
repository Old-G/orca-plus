import { expect, it } from 'vitest'
import { hqOnPlanRowNow } from './hq-lead-reassign-quiet'

it('counts the chat a row holder was continued by, and nothing when the lock table is unreadable', () => {
  const live = (id: string) => (id === 'old' ? 'new' : id)
  expect(hqOnPlanRowNow(() => ['old', 'other'], live)).toEqual(new Set(['new', 'other']))
  expect(
    hqOnPlanRowNow(() => {
      throw new Error('locked')
    }, live)
  ).toBeNull()
})
