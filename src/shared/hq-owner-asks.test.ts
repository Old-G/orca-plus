import { expect, it } from 'vitest'
import { hqChatOutlines, type HqOwnerAskSeen, type HqOwnerAskState } from './hq-owner-asks'

const ask = (sessionId: string, state: HqOwnerAskState, seen = false): HqOwnerAskSeen => ({
  askId: `${sessionId}-${state}`,
  sessionId,
  askedAt: 1,
  state,
  answeredAt: null,
  itemId: null,
  answerItemId: null,
  seenAt: seen ? 2 : null
})

it('outlines a chat until he has seen what became of every message there', () => {
  expect(
    Object.fromEntries(
      hqChatOutlines([
        ask('waits', 'waiting'),
        ask('answered', 'answered'),
        ask('read', 'answered', true),
        ask('stopped', 'stopped'),
        ask('stopped-seen', 'stopped', true),
        ask('unsent', 'notSent'),
        // An unread answer shows over a question still waiting, whichever comes first.
        ask('answer-then-waits', 'answered'),
        ask('answer-then-waits', 'waiting'),
        ask('waits-then-answer', 'waiting'),
        ask('waits-then-answer', 'answered'),
        // Reading one answer does not end the wait for another.
        ask('read-then-waits', 'answered', true),
        ask('read-then-waits', 'waiting')
      ])
    )
  ).toEqual({
    waits: 'waiting',
    answered: 'answer',
    stopped: 'waiting',
    unsent: 'waiting',
    'answer-then-waits': 'answer',
    'waits-then-answer': 'answer',
    'read-then-waits': 'waiting'
  })
})
