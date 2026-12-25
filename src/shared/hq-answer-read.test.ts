import { expect, it } from 'vitest'
import { createHqAnswerReader } from './hq-answer-read'
import type { HqOwnerAskSeen } from './hq-owner-asks'

const answer: HqOwnerAskSeen = {
  askId: 'ask',
  sessionId: 'chat',
  askedAt: 1,
  state: 'answered',
  answeredAt: 2,
  itemId: 'question',
  answerItemId: 'answer',
  seenAt: null
}

/** Each look is a second and whether the answer's end is in sight; the result is when it was noted. */
function notedAt(looks: [second: number, inSight: boolean][]): number[] {
  const noted: number[] = []
  let now = 0
  const look = createHqAnswerReader(async () => noted.push(now))
  for (const [second, inSight] of looks) {
    now = second
    look([answer], () => (inSight ? 3_000 : null), second * 1_000)
  }
  return noted
}

it('takes an answer for read after three seconds in sight without a break', () => {
  expect(
    notedAt([
      [0, true],
      [1, true],
      [2, true],
      [3, true]
    ])
  ).toEqual([3])
  expect(
    notedAt([
      [0, true],
      [2, false],
      [3, true],
      [5, true]
    ])
  ).toEqual([])
})

it('does not count the time the screen slept', () => {
  expect(
    notedAt([
      [0, true],
      [1, true],
      [600, true],
      [601, true],
      [602, true]
    ])
  ).toEqual([])
})
