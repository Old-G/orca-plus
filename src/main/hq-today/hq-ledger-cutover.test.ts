import { describe, expect, it } from 'vitest'
import {
  hqLedgerReplacesScout,
  noteHqLedgerReadFailed,
  noteHqLedgerReadSlack
} from './hq-ledger-cutover'

describe('ledger cutover', () => {
  it('retires the scout only with the ledger on and its own last pass read Slack', () => {
    expect(hqLedgerReplacesScout({})).toBe(false)
    noteHqLedgerReadSlack(true)
    expect(hqLedgerReplacesScout({})).toBe(true)
    expect(hqLedgerReplacesScout({ hqLedger: 'shadow' })).toBe(false)
    noteHqLedgerReadSlack(false)
    expect(hqLedgerReplacesScout({})).toBe(false)
  })

  it('keeps the ledger’s cards through a network blip, not through a rejected token', () => {
    noteHqLedgerReadSlack(true)
    noteHqLedgerReadFailed(new TypeError('fetch failed'), false)
    expect(hqLedgerReplacesScout({})).toBe(true)
    noteHqLedgerReadFailed(new Error('invalid_auth'), false)
    expect(hqLedgerReplacesScout({})).toBe(false)
  })
})
