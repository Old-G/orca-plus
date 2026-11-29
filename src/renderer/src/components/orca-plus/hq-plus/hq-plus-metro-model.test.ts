import { describe, expect, it } from 'vitest'
import { hqPlusMetroBallColumn, hqPlusMetroReport, hqPlusMetroStop } from './hq-plus-metro-model'

const NOW = 1_000_000_000
const base = {
  title: 'W · T1',
  group: 'quiet' as const,
  report: null,
  mr: null,
  waitsOnPerson: false,
  sortAt: NOW,
  now: NOW
}

describe('Metro model (B5)', () => {
  it('reads the three statuses from the report', () => {
    expect(hqPlusMetroReport('DONE · T1 · orca')).toBe('done')
    expect(hqPlusMetroReport('NEEDS DECISION · T2')).toBe('needs')
    expect(hqPlusMetroReport('BLOCKED · T3')).toBe('blocked')
    expect(hqPlusMetroReport('Working on it')).toBeNull()
  })

  it('puts the ball with the owner when the chat needs him', () => {
    const stop = hqPlusMetroStop({ ...base, group: 'needs', sortAt: NOW - 31 * 60_000 })
    expect(stop.holder).toBe('you')
    expect(stop.late).toBe(true)
    expect(hqPlusMetroBallColumn(stop)).toBe('you')
  })

  it('a working chat holds its own ball at its station', () => {
    const stop = hqPlusMetroStop({ ...base, group: 'working', mr: '#12' })
    expect(stop).toMatchObject({ stage: 'review', holder: 'chat', late: false })
    expect(hqPlusMetroBallColumn(stop)).toBe('review')
  })

  it('a DONE report naming a merge sits at Merged with the ball at the lead', () => {
    const stop = hqPlusMetroStop({ ...base, report: 'DONE · B5 · PR #75 влит в custom' })
    expect(stop).toMatchObject({ stage: 'merged', holder: 'lead', report: 'done' })
    expect(hqPlusMetroBallColumn(stop)).toBe('lead')
  })

  it('a shipped report is Done; a REVIEW chat starts at Review', () => {
    expect(hqPlusMetroStop({ ...base, report: 'DONE: выкачен и проверен' }).stage).toBe('done')
    expect(hqPlusMetroStop({ ...base, title: 'REVIEW · T4' }).stage).toBe('review')
  })

  it('a wait on a person puts the ball in the state column; an idle chat has none', () => {
    expect(hqPlusMetroBallColumn(hqPlusMetroStop({ ...base, waitsOnPerson: true }))).toBe('state')
    expect(hqPlusMetroBallColumn(hqPlusMetroStop(base))).toBeNull()
  })

  it('a negated report ("Не выкачено", "не влито") is not a reached stage', () => {
    expect(hqPlusMetroStop({ ...base, report: 'BLOCKED: Не выкачено: нет ключа' }).stage).not.toBe(
      'done'
    )
    expect(
      hqPlusMetroStop({ ...base, report: 'NEEDS DECISION: не влито, красный CI' }).stage
    ).not.toBe('merged')
  })
})
