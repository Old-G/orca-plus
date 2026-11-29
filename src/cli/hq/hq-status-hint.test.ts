import { describe, expect, it } from 'vitest'
import { hqStatusHint } from './hq-status-hint'

describe('hqStatusHint', () => {
  it.each([
    'DONE: PR #1',
    'needs decision — which?',
    'BLOCKED: no key',
    'T3 BLOCKED: no key',
    '\n\nDONE'
  ])('accepts %j', (text) => expect(hqStatusHint(text)).toBeNull())
  it.each(['Привет, готово', 'The work is done', 'W B1: чат 2 вместо чата 1'])(
    'hints on %j',
    (text) => expect(hqStatusHint(text)).toContain('DONE, NEEDS DECISION or BLOCKED')
  )
})
