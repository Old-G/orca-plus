// Router DM burst replay: feeds the DM rows of one day of a router run's cards.tsv through the SAME pure
// functions the intake uses (hqFoldDmBursts, hqIsDmNoise) and prints how many cards the new rule leaves.
// cards.tsv `created` is poll time, so the message time is the Slack ts in the `dedupe` column
// (hq-intake:<channel>:<ts>); rows with the same key count once. The text is cut to 80 chars (enough for
// noise). It holds no owner messages: «the owner answered after» is applied from owner_dm_ts.tsv
// (next to cards.tsv, made by hq-router-replay-dm-owner.ts) when that file exists; without it the line
// owner_rule=off is printed and the numbers are an upper bound.
// Rows with aiVia=answer are a person's answer to a waiting that a chat took (hq-ai-marks, own card
// type): the intake's DM path skips messages that answer a waiting (answersWaiting), so they are counted
// apart as dm_answer_cards and are not part of dm_cards.
// Writes replay.txt (<HQ_REPLAY_FOCUS_KEY>_cards, dm_cards, dm_rows, dm_answer_cards replaced, other lines kept) and
// replay-dm-rows.txt (one line per card and per dropped burst) next to cards.tsv.
// Usage: node node_modules/tsx/dist/cli.mjs scripts/hq-router-replay-dm.ts <cards.tsv> [day=2026-12-18]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hqFoldDmBursts, type HqDmBurstDraft } from '../src/shared/hq-dm-burst'

const [path, day = '2026-12-18'] = process.argv.slice(2)
if (!path) {
  throw new Error('usage: hq-router-replay-dm.ts <cards.tsv> [day]')
}
const [header, ...lines] = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean)
const col = Object.fromEntries(header.split('\t').map((name, i) => [name, i]))
const dir = dirname(path)
const ownerFile = join(dir, 'owner_dm_ts.tsv')
const ownerByChannel = new Map<string, number[]>()
if (existsSync(ownerFile)) {
  // No header row: a line that is not «channel<TAB>ts» (a header, «not checked: …») is skipped below.
  for (const line of readFileSync(ownerFile, 'utf8').split(/\r?\n/)) {
    const [channel, ts] = line.split('\t')
    if (channel && Number.isFinite(Number(ts))) {
      ownerByChannel.set(channel, [
        ...(ownerByChannel.get(channel) ?? []),
        Math.round(Number(ts) * 1000)
      ])
    }
  }
}
const drafts: HqDmBurstDraft[] = []
let answerCards = 0
const seen = new Set<string>()
lines.forEach((line) => {
  const cells = line.split('\t')
  if (cells[col.venue] !== 'dm' || cells[col.day] !== day) {
    return
  }
  const ts = cells[col.dedupe]?.split(':').at(-1) ?? ''
  if (!Number.isFinite(Number(ts)) || seen.has(cells[col.dedupe])) {
    return
  }
  seen.add(cells[col.dedupe])
  if (cells[col.aiVia] === 'answer') {
    answerCards += 1
    return
  }
  const at = Math.round(Number(ts) * 1000)
  drafts.push({
    channel: cells[col.src],
    ts,
    authorSlackId: cells[col.author],
    author: cells[col.author],
    threadTs: null,
    venue: 'dm',
    text: cells[col.text80],
    links: [],
    files: [],
    at,
    via: 'mention',
    directRequest: true,
    ownerReplies: ownerByChannel.get(cells[col.src])?.map((at) => ({ at, root: null }))
  })
})
const { drafts: folded, dropped } = hqFoldDmBursts(drafts)
const hhmm = (at: number): string =>
  new Date(at).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit',
    minute: '2-digit'
  })
const rowLines = [
  ...folded.map(
    (card) =>
      `${hhmm(card.at)} card ${card.author} +${card.more?.length ?? 0} ${card.text.replace(/\s+/g, ' ').slice(0, 60)}`
  ),
  ...dropped.map(
    ({ burst, reason }) =>
      `${hhmm(burst[0].at)} drop:${reason} ${burst[0].author} x${burst.length} ${burst[0].text.replace(/\s+/g, ' ').slice(0, 60)}`
  )
].sort()
// The author the owner named as the day's case and the key it is reported under (local data, not in git).
const focusAuthor = process.env.HQ_REPLAY_FOCUS_AUTHOR ?? ''
const focusKey = `${process.env.HQ_REPLAY_FOCUS_KEY ?? 'focus'}_cards`
const numbers = {
  dm_rows: drafts.length,
  [focusKey]: folded.filter((card) => card.author === focusAuthor).length,
  dm_cards: folded.length,
  dm_answer_cards: answerCards
}
const out = Object.entries(numbers).map(([key, value]) => `${key}=${value}`)
out.push(`owner_rule=${ownerByChannel.size ? 'on' : 'off'}`)
console.log(out.join('\n'))
const replayPath = join(dir, 'replay.txt')
const kept = (existsSync(replayPath) ? readFileSync(replayPath, 'utf8').split(/\r?\n/) : []).filter(
  (line) =>
    line && !new RegExp(`^(dm_rows|${focusKey}|dm_cards|dm_answer_cards|owner_rule)=`).test(line)
)
writeFileSync(replayPath, `${[...kept, ...out].join('\n')}\n`)
writeFileSync(join(dir, 'replay-dm-rows.txt'), `${rowLines.join('\n')}\n`)
