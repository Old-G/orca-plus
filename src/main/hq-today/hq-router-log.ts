// Custom build (router feedback R5d): logs/hq-router.log — the 👾 marks' outcomes (T1c) and what the
// owner's own Slack calls (the ✅ on a done 👾, an approved thanks) came to. Main's console reaches no
// file, so a token without reactions:write / chat:write was silent until now.
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getLogsDirectory } from '../observability/logs-directory'
import type { SlackOwnerResult } from '../slack/slack-owner-actions'

export function writeHqRouterLog(line: string): void {
  writeHqLogFile('hq-router.log', line)
}

/** Appends a line to logs/<name>; main's console reaches no file. */
export function writeHqLogFile(name: string, line: string): void {
  try {
    const dir = getLogsDirectory()
    void mkdir(dir, { recursive: true })
      .then(() => appendFile(join(dir, name), line))
      .catch((error: unknown) => console.warn('[hq-router] log not written', error))
  } catch (error) {
    console.warn('[hq-router] log not written', error)
  }
}

export type HqRouterSlackOwnerCall = 'ack' | 'post'

const HINT: Partial<Record<SlackOwnerResult, string>> = {
  'missing-scope':
    'missing-scope: reconnect Slack in Settings so the token has reactions:write and chat:write',
  'no-token': 'no-token: Slack is not connected',
  gone: 'gone: the message, thread or channel is deleted — dropped, not retried',
  failed: 'failed: Slack refused or did not answer (see the console)'
}

/** One line per owner Slack call: `✅ <channel> <ts> done` or `post <channel> missing-scope: …`. */
export function hqRouterSlackOwnerLine(
  call: HqRouterSlackOwnerCall,
  result: SlackOwnerResult,
  place: { channel: string; ts?: string | null; id?: string | null },
  now: number
): string {
  const what = call === 'ack' ? '✅' : 'post'
  const where = [place.channel || '-', place.ts, place.id ? `draft ${place.id}` : null]
    .filter(Boolean)
    .join(' ')
  return `${new Date(now).toISOString()} ${what} ${where} ${HINT[result] ?? result}\n`
}

export function logHqRouterSlackOwner(
  call: HqRouterSlackOwnerCall,
  result: SlackOwnerResult,
  place: { channel: string; ts?: string | null; id?: string | null },
  write: (line: string) => void = writeHqRouterLog,
  now: number = Date.now()
): void {
  write(hqRouterSlackOwnerLine(call, result, place, now))
}
