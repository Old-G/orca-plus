import { beforeEach, describe, expect, it } from 'vitest'
import {
  hqRouterReaderHint,
  logHqRouterReader,
  resetHqRouterReaderLogForTests,
  withHqRouterReaderError
} from './hq-router-reader-log'

const T = Date.parse('2026-12-10T18:00:00.000Z')

describe('router log lines of the card readers', () => {
  beforeEach(resetHqRouterReaderLogForTests)

  it('writes one line per decision on a source, once', () => {
    const lines: string[] = []
    const link = 'https://app.clickup.com/t/t1?comment=1'
    logHqRouterReader('clickup', link, 'skip: not for the owner', (l) => lines.push(l), T)
    logHqRouterReader('clickup', link, 'skip: not for the owner', (l) => lines.push(l), T)
    logHqRouterReader('clickup', link, 'card: Where to?', (l) => lines.push(l), T)
    expect(lines).toEqual([
      `2026-12-10T18:00:00.000Z card clickup ${link} skip: not for the owner\n`,
      `2026-12-10T18:00:00.000Z card clickup ${link} card: Where to?\n`
    ])
  })

  it('a dead Gmail sign-in says to reconnect; the same failure is logged once an hour', () => {
    expect(hqRouterReaderHint('mail', 'Bad Request')).toMatch(/reconnect Gmail in Settings/)
    expect(hqRouterReaderHint('mail', 'fetch failed')).toBeNull()
    expect(hqRouterReaderHint('clickup', 'Bad Request')).toBeNull()
    const lines: string[] = []
    const reported: unknown[] = []
    let now = T
    const onError = withHqRouterReaderError(
      'mail',
      'Letters from people not read',
      (error) => reported.push(error),
      (l) => lines.push(l),
      () => now
    )
    onError(new Error('Bad Request'))
    onError(new Error('Bad Request'))
    now += 61 * 60_000
    onError(new Error('Bad Request'))
    expect(reported).toHaveLength(3)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      '2026-12-10T18:00:00.000Z card mail - error: Letters from people not read: Bad Request — Gmail sign-in expired: reconnect Gmail in Settings\n'
    )
  })
})
