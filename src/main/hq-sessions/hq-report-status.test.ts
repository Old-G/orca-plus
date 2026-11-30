import { describe, expect, it } from 'vitest'
import { hqReportStatus } from './hq-report-status'

describe('hqReportStatus (C4)', () => {
  it('reads DONE, with or without a row id, and the owner-waiting statuses', () => {
    expect(hqReportStatus('DONE · C3: merged')).toBe('done')
    expect(hqReportStatus('\n\nC3 DONE · merged')).toBe('done')
    expect(hqReportStatus('NEEDS DECISION · a or b?')).toBe('waiting')
    expect(hqReportStatus('T3 BLOCKED: no access')).toBe('waiting')
  })

  it('does not read a longer word or a later line as DONE', () => {
    expect(hqReportStatus('DONEZO')).toBeNull()
    expect(hqReportStatus('Done, now waiting for you')).toBeNull()
    expect(hqReportStatus('Работа идёт\nDONE · later')).toBeNull()
    expect(hqReportStatus('')).toBeNull()
    expect(hqReportStatus(null)).toBeNull()
  })
})
