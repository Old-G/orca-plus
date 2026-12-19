// Router DM burst replay, step 1 (read-only): saves the owner's own message times in the DMs of one day
// to <run dir>/owner_dm_ts.tsv (channel, ts), for scripts/hq-router-replay-dm.ts to apply «the owner
// answered after the burst». Only conversations.history (GET) is called; only ts of messages written by
// the owner are kept (no text). The token comes from SLACK_USER_TOKEN (the owner's xoxp- token) and is
// never printed; the owner's id from SLACK_OWNER_ID.
// Usage: SLACK_USER_TOKEN=… SLACK_OWNER_ID=U… node node_modules/tsx/dist/cli.mjs \
//   scripts/hq-router-replay-dm-owner.ts <cards.tsv> <owner_dm_ts.tsv> [day=2026-12-18]
import { readFileSync, writeFileSync } from 'node:fs'

const [cardsPath, outPath, day = '2026-12-18'] = process.argv.slice(2)
const token = process.env.SLACK_USER_TOKEN
const owner = process.env.SLACK_OWNER_ID
if (!cardsPath || !outPath || !token || !owner) {
  throw new Error(
    'usage: SLACK_USER_TOKEN=… SLACK_OWNER_ID=… hq-router-replay-dm-owner.ts <cards.tsv> <out.tsv> [day]'
  )
}
const [header, ...lines] = readFileSync(cardsPath, 'utf8').split(/\r?\n/).filter(Boolean)
const col = Object.fromEntries(header.split('\t').map((name, i) => [name, i]))
const channels = [
  ...new Set(
    lines
      .map((line) => line.split('\t'))
      .filter((cells) => cells[col.venue] === 'dm' && cells[col.day] === day)
      .map((cells) => cells[col.src])
  )
]
// 00:00 Asia/Jerusalem of the day (UTC+2 in December).
const oldest = Date.parse(`${day}T00:00:00+02:00`) / 1000
const rows: string[] = []
for (const channel of channels) {
  let cursor = ''
  do {
    const url = new URL('https://slack.com/api/conversations.history')
    url.searchParams.set('channel', channel)
    url.searchParams.set('oldest', String(oldest))
    // Why (Codex R1): only the replayed day — a later reply is not an answer on that day.
    url.searchParams.set('latest', String(oldest + 86_400))
    url.searchParams.set('limit', '200')
    if (cursor) {
      url.searchParams.set('cursor', cursor)
    }
    const body = (await (
      await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as {
      ok: boolean
      error?: string
      messages?: { user?: string; ts: string }[]
      response_metadata?: { next_cursor?: string }
    }
    if (!body.ok) {
      console.error(`${channel}: ${body.error}`)
      break
    }
    for (const message of body.messages ?? []) {
      if (message.user === owner) {
        rows.push(`${channel}\t${message.ts}`)
      }
    }
    cursor = body.response_metadata?.next_cursor ?? ''
  } while (cursor)
}
writeFileSync(outPath, `channel\tts\n${rows.join('\n')}\n`)
console.log(`channels=${channels.length} owner_messages=${rows.length}`)
