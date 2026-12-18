// Custom build (router DM burst, owner 18.12): replays the 16 router decisions of 2026-12-18 through the NEW
// routing (exact signals with the topic check, then the model with the DM context) and scores them against
// what the owner chose. Reads a COPY of orca-plus-pulse.db (SELECT only); the model is the app's own Jev
// body over OpenRouter, the key from hq-router.env (never printed). Nothing is sent to Slack or anyone.
// Not recorded in the log: the offered chat roster, our open questions, topics — they are rebuilt from the
// logged top-3, the stored route (alternatives, `why`) and the gold chat, so the roster is smaller (3–6
// chats) than the app's eight. History (where the owner sent this DM before) comes from the earlier `chosen` of router_log; a history chat
// the log did not offer joins the roster under its address.
// Usage: node --experimental-strip-types scripts/hq-router-replay-1218.ts <copy.db> [--no-model]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tsImport } from 'tsx/esm/api'
import type { HqRouterChat, HqRouterTopic } from '../src/shared/hq-router'
import type * as RouterTypes from '../src/main/hq-today/hq-router'

const RUN = join(homedir(), 'Desktop/Projects/HQ/runs/2026-12-18-router-dm-burst')
const KEY_FILE = join(homedir(), 'Library/Application Support/orca-plus/hq-router.env')
const DAY_MS = 24 * 60 * 60_000
const dbPath = process.argv.slice(2).find((arg) => !arg.startsWith('--'))
const noModel = process.argv.includes('--no-model')
if (!dbPath) {
  throw new Error('usage: hq-router-replay-1218.ts <copy.db> [--no-model]')
}

type RouterModule = typeof RouterTypes
const { routeHqIntake, hqRouterJevCall, hqRouterKey } = (await tsImport(
  '../src/main/hq-today/hq-router.ts',
  import.meta.url
)) as RouterModule

const db = new DatabaseSync(dbPath, { readOnly: true })
const tsv = readFileSync(join(RUN, 'router_log.tsv'), 'utf8')
  .split('\n')
  .slice(1)
  .filter((line) => line.startsWith('12-18'))
  .map((line) => line.split('\t'))

/** «Title [address]» as the log prints a chat. */
const parseChat = (cell: string): { title: string; address: string | null } => {
  const match = /^(.*?)(?: \[([^\]]*)\])?$/.exec(cell.trim())
  return { title: (match?.[1] ?? cell).trim(), address: match?.[2] ?? null }
}
const norm = (title: string): string => title.replace(/\s+/g, ' ').trim()

const key = hqRouterKey(process.env, KEY_FILE, (path: string) =>
  existsSync(path) ? readFileSync(path, 'utf8') : null
)
const call = !noModel && key ? hqRouterJevCall(key) : null
// One retry on a transient error; the reason is printed, the key never.
const jev = call
  ? async (body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
      try {
        return await call(body, signal)
      } catch (error) {
        console.log(`  model call failed (${String(error)}), retrying once`)
        return call(body, signal)
      }
    }
  : null
if (!noModel && !jev) {
  throw new Error('no OPENROUTER_API_KEY in hq-router.env')
}

// Every chat title the log ever printed, by session id: the top-3 column pairs with the `top` ids.
const allTitles = new Map<string, { title: string; address: string | null }>()
for (const line of readFileSync(join(RUN, 'router_log.tsv'), 'utf8').split('\n').slice(1)) {
  const cols = line.split('\t')
  const row = cols[1]
    ? (db.prepare('SELECT top, chosen FROM router_log WHERE key = ?').get(cols[1]) as
        | { top: string; chosen: string | null }
        | undefined)
    : undefined
  JSON.parse(row?.top ?? '[]').forEach((id: string, index: number) => {
    const cell = (cols[9] ?? '').split(' | ')[index]
    if (cell && id !== 'new') {
      allTitles.set(id, parseChat(cell))
    }
  })
  if (row?.chosen && cols[6]) {
    allTitles.set(row.chosen, parseChat(cols[6]))
  }
}

type Row = { at: string; howOld: string; howNew: string; picked: string; gold: string; ok: string }
const rows: Row[] = []

for (const cols of tsv) {
  const [at, rowKey, howOld, , , , chosenCell, , , top3] = cols
  const log = db.prepare('SELECT top, chosen FROM router_log WHERE key = ?').get(rowKey) as
    | { top: string; chosen: string | null }
    | undefined
  const [, channel, ts] = rowKey.split(':')
  const inbox = db
    .prepare(
      "SELECT ref_id FROM inbox WHERE kind = 'hq-intake' AND ref_id LIKE ? AND ref_id LIKE ?"
    )
    .all(`%"${ts}"%`, `%"${channel}"%`) as { ref_id: string }[]
  const ref = JSON.parse(inbox[0].ref_id)
  const route = ref.route ?? {}
  const top: string[] = JSON.parse(log?.top ?? '[]')
  const topTitles = top3.split(' | ').map(parseChat)
  const titleOf = new Map<string, { title: string; address: string | null }>()
  top.forEach((id, index) => titleOf.set(id, topTitles[index] ?? { title: id, address: null }))
  for (const alt of route.alternatives ?? []) {
    titleOf.set(alt.sessionId, {
      title: alt.title,
      address: titleOf.get(alt.sessionId)?.address ?? null
    })
  }
  if (route.target && route.target !== 'new' && route.targetTitle) {
    titleOf.set(route.target, {
      title: route.targetTitle,
      address: titleOf.get(route.target)?.address ?? null
    })
  }
  const gold = chosenCell ? parseChat(chosenCell) : null
  if (log?.chosen) {
    titleOf.set(log.chosen, {
      ...(gold ?? { title: log.chosen, address: null }),
      address: gold?.address ?? null
    })
  }
  // History: where the owner sent this DM's earlier messages (router_log `chosen`, before this mark),
  // newest first, by title (a chat's successor has another session id). Known titles only; a history chat
  // the log did not offer joins the roster, as the app's open list had it.
  const historyTitles = (
    db
      .prepare(
        `SELECT chosen FROM router_log WHERE key LIKE ? AND at < ? AND chosen IS NOT NULL AND chosen != 'new'
           ORDER BY at DESC LIMIT 12`
      )
      .all(`slack:${channel}:%`, ref.at) as { chosen: string }[]
  )
    .map((entry) => allTitles.get(entry.chosen))
    .filter((chat): chat is { title: string; address: string | null } => !!chat)
  const history: string[] = []
  for (const chat of historyTitles) {
    const known = [...titleOf.entries()].find(([, other]) => norm(other.title) === norm(chat.title))
    const id = known?.[0] ?? `history:${norm(chat.title)}`
    if (!known) {
      titleOf.set(id, chat)
    }
    if (!history.includes(id) && history.length < 3) {
      history.push(id)
    }
  }
  const roster: HqRouterChat[] = [...titleOf.entries()]
    .filter(([id]) => id !== 'new')
    .map(([id, chat], index) => ({
      sessionId: id,
      title: chat.title,
      address: chat.address,
      project: null,
      repoId: null,
      role: chat.title.startsWith('LEAD') ? 'lead' : chat.title.startsWith('W ·') ? 'worker' : null,
      leadId: null,
      taskRef: /DEV-\d+/.exec(chat.title)?.[0] ?? null,
      lastReport: null,
      waitsOnAuthor: [],
      lastActivityAt: ref.at - index * 60_000
    }))

  // The signals the old route stood on, as they were: a breadcrumb, a bound thread, our open question,
  // the author's one open topic. The owner's later choices (router_bindings 'choice') are not used.
  const crumb =
    howOld === 'crumb' && route.target !== 'new'
      ? { chat: route.target, lead: null, chatTitle: route.targetTitle ?? null }
      : null
  const asked = howOld === 'question' ? /We asked them: «([^»]*)»/.exec(route.why ?? '')?.[1] : null
  const topicSaid = howOld === 'topic' ? /last: «([^»]*)»/.exec(route.why ?? '')?.[1] : null
  const topics: HqRouterTopic[] =
    howOld === 'topic'
      ? [{ chat: route.target, work: '', text: topicSaid ?? '', at: ref.at, source: 'message' }]
      : []
  const draft = {
    channel,
    ts,
    threadTs: ref.threadTs ?? null,
    author: ref.author,
    authorSlackId: ref.authorSlackId ?? null,
    venue: ref.venue,
    text: ref.text,
    links: ref.links ?? [],
    files: ref.files ?? [],
    permalink: ref.permalink ?? null,
    at: ref.at
  }
  // The DM of the 24 h before the mark, from the ledger's own copy (it lacks lines the ledger never saw).
  const dmLines = (): string[] =>
    (
      db
        .prepare(
          `SELECT m.direction, m.author, m.text FROM conversation_messages m JOIN conversations c
             ON c.id = m.conversation_id WHERE c.key LIKE ? AND m.at >= ? AND m.at <= ? ORDER BY m.at`
        )
        .all(`slack:${channel}:%`, ref.at - DAY_MS, ref.at) as {
        direction: string
        author: string | null
        text: string
      }[]
    ).map(
      (m) =>
        `${m.direction === 'out' ? 'Me' : (m.author ?? ref.author)}: ${m.text.replace(/\s+/g, ' ').trim()}`
    )

  const routed = await routeHqIntake(draft, {
    chats: () => roster,
    crumb: () => crumb,
    boundChat: () => (howOld === 'thread' ? route.target : null),
    history: () => history,
    topics: () => topics,
    waitsOn: () => new Map(asked && route.target !== 'new' ? [[route.target, [asked]]] : []),
    dmContext: async () => (draft.venue === 'dm' || draft.venue === 'group' ? dmLines() : []),
    jev,
    fallback: async () => ({ ok: false, error: 'no fallback model in the replay' }),
    timeoutMs: 20_000,
    now: () => ref.at
  })
  const picked = routed.target === 'new' ? 'NEW' : norm(routed.targetTitle ?? routed.target)
  const goldTitle = gold ? norm(gold.title) : 'NEW (no owner choice; kept as routed)'
  const ok = gold
    ? picked === goldTitle
      ? 'ok'
      : 'MISS'
    : picked === 'NEW'
      ? 'n/a (ok if NEW)'
      : 'n/a'
  rows.push({ at, howOld, howNew: routed.how, picked, gold: goldTitle, ok })
  console.log(
    `${at} ${howOld} -> ${routed.how} | ${picked} | ${goldTitle} | ${ok} [roster ${roster.length}, history ${history.length}, dm ${dmLines().length}]`
  )
}

const scored = rows.filter((row) => row.ok === 'ok' || row.ok === 'MISS')
const match = scored.filter((row) => row.ok === 'ok').length
// The chat the owner named as the day's hard case, and the key it is reported under (local data, not in git).
const focusPrefix = process.env.HQ_REPLAY_FOCUS_TITLE ?? ''
const focusKey = process.env.HQ_REPLAY_FOCUS_KEY ?? 'focus'
const focus = focusPrefix ? scored.filter((row) => row.gold.startsWith(focusPrefix)) : []
const lines = {
  router_match: String(match),
  router_total: String(scored.length),
  [`${focusKey}_ok`]: String(focus.filter((row) => row.ok === 'ok').length),
  [`${focusKey}_total`]: String(focus.length)
}
console.log(lines)
if (!noModel) {
  const out = join(RUN, 'replay.txt')
  const kept = existsSync(out)
    ? readFileSync(out, 'utf8')
        .split('\n')
        .filter((line) => line && !(line.split('=')[0] in lines))
    : []
  writeFileSync(
    out,
    `${[...kept, ...Object.entries(lines).map(([k, v]) => `${k}=${v}`)].join('\n')}\n`
  )
  writeFileSync(
    join(RUN, 'replay-router-rows.txt'),
    `${['at\thow_old\thow_new\tpicked\tgold\tok', ...rows.map((r) => Object.values(r).join('\t'))].join('\n')}\n`
  )
}
