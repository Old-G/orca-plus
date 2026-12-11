import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  forgetHqRouterMailbox,
  forgetHqRouterLogMail,
  hqRouterMailDiagId,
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

// T13 (Codex P1 mailbox-data-retained): the log keeps no Gmail address or message id, and a disconnect
// leaves no line of the mailbox's letters.
describe('mail in the router log', () => {
  beforeEach(resetHqRouterReaderLogForTests)

  const GMAIL = 'https://mail.google.com/mail/?authuser=ann%40example.com#all/18c0ffee'

  it('names a letter by an opaque id that changes after a disconnect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hq-router-log-'))
    try {
      const lines: string[] = []
      logHqRouterReader('mail', GMAIL, 'skip: not for the owner', (l) => lines.push(l), T)
      logHqRouterReader('mail', GMAIL, 'skip: not for the owner', (l) => lines.push(l), T)
      const id = hqRouterMailDiagId(GMAIL)
      expect(lines).toEqual([`2026-12-10T18:00:00.000Z card mail ${id} skip: not for the owner\n`])
      expect(id).toMatch(/^mail#[0-9a-f]{12}$/)
      await forgetHqRouterMailbox(join(dir, 'none.log'))
      expect(hqRouterMailDiagId(GMAIL)).not.toBe(id)
      // The once-only memory went with the mailbox: the same letter of a new sign-in is logged again.
      logHqRouterReader('mail', GMAIL, 'skip: not for the owner', (l) => lines.push(l), T)
      expect(lines).toHaveLength(2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('drops lines with Gmail data on start, and every letter line on a disconnect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hq-router-log-'))
    const path = join(dir, 'hq-router.log')
    const clickup = `${T} card clickup https://app.clickup.com/t/t1 card: Where to?\n`
    const failure = `${T} card mail - error: Letters from people not read: fetch failed\n`
    const letter = `${T} card mail mail#0123456789ab skip: older than 12 h\n`
    const slack = `${T} ✅ C1 1.2 done\n`
    try {
      await writeFile(
        path,
        [
          clickup,
          `${T} card mail ${GMAIL} skip: not for the owner\n`,
          `${T} card mail gmail:18c0ffee m1 skip: no link\n`,
          failure,
          letter,
          slack
        ].join('')
      )
      await forgetHqRouterLogMail(false, path)
      expect(await readFile(path, 'utf-8')).toBe([clickup, failure, letter, slack].join(''))
      await forgetHqRouterMailbox(path)
      expect(await readFile(path, 'utf-8')).toBe([clickup, failure, slack].join(''))
      await forgetHqRouterLogMail(false, join(dir, 'missing.log'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
