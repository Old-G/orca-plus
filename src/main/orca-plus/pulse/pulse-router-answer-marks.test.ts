import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { routerAnswerMarksApi } from './pulse-router-answer-marks'

const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})

describe('router_answer_marks', () => {
  it('keeps the first state of a 👾 and starts once', () => {
    const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
    open.push(c)
    const api = routerAnswerMarksApi(() => c)
    expect(api.answerMarksStarted()).toBe(false)
    expect(api.answerMark('hq-intake:C1:1.1')).toBeNull()
    api.recordAnswerMark('hq-intake:C1:1.1', 'routed', 10)
    api.recordAnswerMark('hq-intake:C1:1.1', 'settled', 20)
    expect(api.answerMark('hq-intake:C1:1.1')).toBe('routed')
    api.startAnswerMarks(30)
    api.startAnswerMarks(40)
    expect(api.answerMarksStarted()).toBe(true)
    // The start row is not a 👾 of its own.
    expect(api.answerMark('')).toBeNull()
  })
})
