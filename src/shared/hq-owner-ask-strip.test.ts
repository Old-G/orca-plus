import { expect, it } from 'vitest'
import type { HqOwnerAskSeen } from './hq-owner-asks'
import { hqAskRowReady, hqAskRowsHeld, hqNextAnswer, hqOwnerAskStrip } from './hq-owner-ask-strip'

const MIN = 60_000
const NOW = 1_798_000_000_000
const ask = (
  sessionId: string,
  minutesAgo: number,
  state: HqOwnerAskSeen['state'],
  seenMinutesAgo: number | null = null
): HqOwnerAskSeen => ({
  askId: `${sessionId}-${minutesAgo}`,
  sessionId,
  askedAt: NOW - minutesAgo * MIN,
  text: '',
  state,
  answeredAt: null,
  itemId: `${sessionId}-${minutesAgo}`,
  answerItemId: null,
  seenAt: seenMinutesAgo === null ? null : NOW - seenMinutesAgo * MIN
})
const lines = (rows: { sessionId: string; state: string }[]) =>
  rows.map((row) => `${row.sessionId} ${row.state}`)

it('stands in the order he asked, and neither a second message nor a read moves a line', () => {
  const asks = [
    ask('second', 30, 'waiting'),
    ask('first', 40, 'answered'),
    ask('first', 5, 'waiting'),
    ask('third', 20, 'answered')
  ]
  expect(lines(hqOwnerAskStrip(asks, NOW).rows)).toEqual([
    'first answered',
    'second waiting',
    'third answered'
  ])
  asks[1] = ask('first', 40, 'answered', 1)
  asks[3] = ask('third', 20, 'answered', 1)
  expect(lines(hqOwnerAskStrip(asks, NOW).rows)).toEqual([
    'first waiting',
    'second waiting',
    'third read'
  ])
})

it('loses no answer: every unread one is on a line, however old; a read one leaves later', () => {
  const strip = hqOwnerAskStrip(
    [
      ask('old', 3 * 1440, 'answered'),
      ask('refused', 10, 'notSent'),
      ask('read', 90, 'answered', 16),
      ask('longRead', 3000, 'answered', 2000)
    ],
    NOW
  )
  expect(lines(strip.earlier)).toEqual(['old answered'])
  expect(lines(strip.rows)).toEqual(['refused notSent'])
  expect(lines(strip.read)).toEqual(['read read'])
})

it('walks the answers one by one, past the waiting and the read, and round again', () => {
  const asks = [
    ask('a', 50, 'answered'),
    ask('b', 40, 'waiting'),
    ask('c', 30, 'answered'),
    ask('d', 20, 'answered', 2),
    ask('e', 10, 'stopped')
  ]
  const strip = hqOwnerAskStrip(asks, NOW)
  const walked: string[] = []
  let at = hqNextAnswer(strip, null)
  for (let step = 0; step < 4 && at; step += 1) {
    walked.push(at.sessionId)
    at = hqNextAnswer(strip, at)
  }
  expect(walked).toEqual(['a', 'c', 'e', 'a'])

  // Read while he was there: the walk goes on from its place, not from the start.
  asks[2] = ask('c', 30, 'answered', 0)
  const c = strip.rows.find((row) => row.sessionId === 'c')!
  expect(hqNextAnswer(hqOwnerAskStrip(asks, NOW), c)?.sessionId).toBe('e')
  expect(strip.rows.filter(hqAskRowReady)).toHaveLength(3)
})

it('holds the lines in place, yet shows an answer that came', () => {
  const shown = hqOwnerAskStrip([ask('a', 9, 'waiting'), ask('b', 8, 'answered')], NOW).rows
  const next = hqOwnerAskStrip([ask('a', 9, 'answered'), ask('c', 7, 'waiting')], NOW).rows
  expect(lines(hqAskRowsHeld(shown, next))).toEqual(['a answered', 'b answered'])
})
