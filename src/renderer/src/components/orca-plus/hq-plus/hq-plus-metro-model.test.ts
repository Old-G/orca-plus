import { describe, expect, it } from 'vitest'
import {
  hqPlusMetroBallColumn,
  hqPlusMetroCode,
  hqPlusMetroLayout,
  hqPlusMetroLineName,
  hqPlusMetroReport,
  hqPlusMetroStop
} from './hq-plus-metro-model'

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

describe('Metro layout (C3b, as the v3 mock-up)', () => {
  it('stacks lines with a trunk in the middle of their rows', () => {
    const { lines, height } = hqPlusMetroLayout([3, 1])
    expect(lines[0]).toEqual({ y0: 78, rows: [100, 146, 192], trunk: 146 })
    expect(lines[1].y0).toBe(258)
    expect(lines[1].rows).toEqual([280])
    expect(lines[1].trunk).toBe(280)
    expect(height).toBe(346)
  })

  it('keeps one row of room for an empty line', () => {
    const { lines, height } = hqPlusMetroLayout([0])
    expect(lines[0].rows).toEqual([])
    expect(lines[0].trunk).toBe(100)
    expect(height).toBe(166)
  })

  it('reads the train code from a worker title', () => {
    expect(hqPlusMetroCode('W · C3b Metro как макет. От лида (LEAD · x)')).toEqual({
      code: 'C3b',
      caption: 'Metro как макет'
    })
    expect(hqPlusMetroCode('REVIEW · T4: closes old tab')).toEqual({
      code: 'T4',
      caption: 'closes old tab'
    })
    expect(hqPlusMetroCode('Fix the sidebar')).toEqual({ code: 'Fix', caption: 'Fix the sidebar' })
    expect(hqPlusMetroCode('DEV-19183 fix login')).toEqual({
      code: 'DEV-19183',
      caption: 'fix login'
    })
    expect(hqPlusMetroCode('[Metro] fix')).toEqual({ code: 'Metro', caption: '[Metro] fix' })
    expect(hqPlusMetroCode('UI polish')).toEqual({ code: 'UI', caption: 'UI polish' })
    expect(hqPlusMetroCode('Fix Lead: scoring')).toEqual({
      code: 'Fix',
      caption: 'Fix Lead: scoring'
    })
    expect(hqPlusMetroCode('Fix the bar From the lead (x)')).toEqual({
      code: 'Fix',
      caption: 'Fix the bar'
    })
    expect(hqPlusMetroLineName('LEAD · Orca+ вид сверху')).toBe('Orca+ вид сверху')
  })
})
