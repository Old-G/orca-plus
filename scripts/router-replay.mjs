// Custom build (router v4 T1, owner 08.12): the current resolver (routeHqIntake) over the gold set, each
// mark on the records as they were then — rows written after the mark are rolled back for its turn
// (sessions opened later gone, closed later open again, bindings, links, moves, handovers, messages,
// approvals and waitings after it gone). No model is called: a weak class (model / topics / fallback)
// takes the pick the router logged for that mark. Plans' DONE rows and tabs are not read (all chats open).
// Scored: the owner's outcome (confirmed / corrected / corrected-new); gone-bound apart. «no-ledger»: the
// ledger never saw the message, so its thread and footers are unknown here.
// Correct = the gold chat or one of its work (same task chain); `new` only matches `new`.
// Prints `REPLAY strong=<share> weak=<share> n=<N>` and the share per class.
// Usage: node scripts/router-offline-eval.mjs <gold.jsonl> --replay [--db <path>] [--debug]
//        node scripts/router-offline-eval.mjs --explain <slack link|key> [--db <path>]
import { readFileSync } from 'node:fs'
import { load, routerSnapshot } from './router-snapshot.mjs'

const args = process.argv.slice(2)
const dbArg = args.includes('--db') ? args[args.indexOf('--db') + 1] : undefined
const { core } = await routerSnapshot(dbArg)
const db = core.db

if (args.includes('--explain')) {
  const { routerExplain } = await load('src/main/orca-plus/pulse/pulse-router-explain.ts')
  const { formatHqRouteExplain, hqRouteExplainKey } = await load('src/shared/hq-route-explain.ts')
  const input = args[args.indexOf('--explain') + 1] ?? ''
  const key = hqRouteExplainKey(input)
  if (!key) {
    throw new Error(`not a Slack link or router key: ${input}`)
  }
  console.log(formatHqRouteExplain(routerExplain(core, key)))
  core.close()
  // Why the callback: a piped stdout drains before the exit.
  await new Promise((resolve) => process.stdout.write('', resolve))
  process.exit(0)
}

const { routeHqIntake } = await load('src/main/hq-today/hq-router.ts')
const { hqRouterChatState } = await load('src/shared/hq-router.ts')
const pr = await load('src/main/orca-plus/pulse/pulse-router.ts')
const { liveChatOf, routerBindingFor, taskOfChat } = await load(
  'src/main/orca-plus/pulse/pulse-router-graph.ts'
)
const { routerPersonTopics } = await load('src/main/orca-plus/pulse/pulse-router-topics.ts')
// Router v4 T3: `--anchor` asks the resolver without a model first; its answer is the strong class
// `anchor`, and only a 👾 it leaves («no answer») goes on to the chain above as before.
const anchorMode = args.includes('--anchor')
const dumpPath = args.includes('--dump') ? args[args.indexOf('--dump') + 1] : null
const dumped = []
const { routerAnchorResolve } = await load('src/main/orca-plus/pulse/pulse-router-anchor.ts')
// Router v4 T4: `--dispatch` — where the route is only a guess (WEAK), the dispatcher sends by the anchor
// when its evidence holds, else the card stays. Scored on the owner's outcome only:
// `REPLAY auto_precision=<right/sent> auto=<sent>/<owner-decided marks> card=<weak marks left to the card>`.
const dispatchMode = args.includes('--dispatch')
const { routerDispatch } = await load('src/main/orca-plus/pulse/pulse-router-dispatch.ts')
const { hqRouterDispatchRoute } = await load('src/main/hq-today/hq-router-dispatch.ts')
const WEAK = new Set(['fallback', 'none', 'model', 'topics', 'topic'])
// Why `owner`: a mark the router itself sent (`auto`) has no owner's decision — its «gold» is the router's
// own pick, so it is out of both the precision and the denominator.
const dispatchTally = { sent: 0, right: 0, card: 0, owner: 0, whyNot: {} }
// Router v4 T6: every send by itself, as the live 👾 path makes it — the route (the dispatcher's where it
// sent), its anchor hint, the auto gate and the middle zone (send-first). The class records are left empty:
// a class past its thresholds still sends only from HQ_ROUTER_SEND_FIRST_HOWS, as send-first does anyway.
// `--no-question-proof`: the same count with T6's rule off (a `question` taken as proven), for comparison.
const { anchorProofTarget, withAutoGate, withSendFirst } = await load(
  'src/main/hq-today/hq-router-auto-gate.ts'
)
const noQuestionProof = args.includes('--no-question-proof')
// Codex r1: the anchor-only route is a diagnostic with no send of its own — the two do not mix.
if (anchorMode && dispatchMode) {
  throw new Error('--anchor and --dispatch do not mix')
}
// Codex r1: a pasted link or a To work card never sends by itself — only a 👾 (its mark event) counts.
const marked = (c) =>
  !!db
    .prepare("SELECT 1 FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? LIMIT 1")
    .get(c.channel, c.ts)
const sendTally = { sent: 0, right: 0, byHow: {}, marks: 0 }

const goldPath = args.find((arg) => !arg.startsWith('--') && arg !== dbArg && arg !== dumpPath)
const everyMark = readFileSync(goldPath, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))
// Why the router's own sends apart (Codex 08.12): `sent-first` / `auto` are its guess, not the owner's word —
// a gold file written before router-gold dropped them still has them as «confirmed».
const ROUTER_ONLY = new Set(['sent-first', 'auto'])
// Codex r2: an automatic new-chat start (`hqRouterNoChatAuto`) logs `other` with its own reason — no owner's
// word either, unless his «Wrong chat» was laid over it (`fixed`).
const ROUTER_REASONS = new Set(['no-chat-project', 'no-chat-hq'])
const routerOnly = (c) =>
  (c.label === 'confirmed' && ROUTER_ONLY.has(c.logged?.outcome)) ||
  (!c.fixed && c.logged?.outcome === 'other' && ROUTER_REASONS.has(c.logged?.reason))
const cases = everyMark.filter((c) => c.gold && !routerOnly(c))

const STRONG = new Set(['crumb', 'thread', 'ref', 'question', 'anchor'])
const ROLES = new Set(['lead', 'sublead', 'worker', 'review'])
// The records as of `at`: what was written later is undone for this mark only (rolled back after).
const asOf = (at, ownConv) => {
  const del = (table, col) => db.prepare(`DELETE FROM ${table} WHERE ${col} > ?`).run(at)
  db.prepare('DELETE FROM sessions WHERE opened_at > ?').run(at)
  db.prepare(
    "UPDATE sessions SET closed_at = NULL, state = 'waiting' WHERE closed_at > ? OR (state = 'closed' AND last_activity_at > ?)"
  ).run(at, at)
  db.prepare('UPDATE sessions SET last_activity_at = ? WHERE last_activity_at > ?').run(at, at)
  for (const [table, col] of [
    ['chat_links', 'at'],
    ['chat_roles', 'at'],
    ['chat_lead_moves', 'at'],
    ['lead_handovers', 'at'],
    ['router_bindings', 'at'],
    ['conversation_messages', 'at'],
    ['conversations', 'created_at'],
    ['decisions', 'decided_at'],
    ['waitings', 'created_at'],
    ['journal', 'at'],
    ['chat_events', 'at']
  ]) {
    del(table, col)
  }
  db.prepare("UPDATE waitings SET status = 'open', resolved_at = NULL WHERE resolved_at > ?").run(
    at
  )
  // Why: a thread's chat is set when it is sent, maybe by this very mark. Codex r2 08.12: rebuilt from the
  // writes that set it, as of `at` (later ones are rolled back above) — the newest of our sent message with
  // its chat (noteSendingChat) and the owner's choice for the thread (bindChosenThread); neither → none.
  if (ownConv) {
    const [, channel, root] = ownConv.split(':')
    const sent = db
      .prepare(
        "SELECT m.session_id AS chat, m.at FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.key = ? AND m.direction = 'out' AND m.session_id IS NOT NULL ORDER BY m.at DESC LIMIT 1"
      )
      .get(ownConv)
    const chose = db
      .prepare(
        "SELECT chat, at FROM router_bindings WHERE channel = ? AND ts = ? AND source = 'choice'"
      )
      .get(channel, `choice:${root}`)
    const newest = [sent, chose].filter(Boolean).sort((a, b) => b.at - a.at)[0]
    db.prepare('UPDATE conversations SET session_id = ? WHERE key = ?').run(
      newest?.chat ?? null,
      ownConv
    )
  }
}

const chatsAt = (at) =>
  db
    // Why a month (as hqRouterChats): older chats are not offered.
    .prepare(
      "SELECT * FROM sessions WHERE closed_at IS NULL AND state <> 'closed' AND last_activity_at >= ?"
    )
    .all(at - 30 * 24 * 60 * 60_000)
    .filter((s) => liveChatOf(core, s.session_id) === s.session_id)
    .map((s) => {
      const role = db
        .prepare('SELECT role FROM chat_roles WHERE session_id = ?')
        .get(s.session_id)?.role
      const lead = pr.leadOfChat(core, s.session_id)
      return {
        sessionId: s.session_id,
        // Why the id in the title: the model stub maps an answer back by it, never by a title alone.
        title: `${s.address || 'chat'} #${s.session_id}`,
        project: s.project,
        repoId: s.worktree_id?.split('::')[0] || null,
        worktreeId: s.worktree_id || null,
        role: role && ROLES.has(role) ? role : null,
        leadId: lead && lead !== s.session_id ? lead : null,
        taskRef: s.task_ref,
        lastReport: null,
        waitsOnAuthor: [],
        lastActivityAt: Math.min(s.last_activity_at, at),
        finished: false,
        state: hqRouterChatState(s.state, null)
      }
    })

// Codex 08.12: a 👾 the ledger never kept — its words from the mark event (not a card's summary).
const markText = (c) => {
  const row = db
    .prepare(
      "SELECT detail FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? LIMIT 1"
    )
    .get(c.channel, c.ts)
  const detail = row ? JSON.parse(row.detail ?? '{}') : {}
  return detail.textIsCard ? '' : (detail.text ?? '')
}
const textOf = (c) =>
  (c.conv
    ? db
        .prepare(
          'SELECT m.text FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.key = ? AND m.ts = ?'
        )
        .get(c.conv, c.ts)?.text
    : null) ?? markText(c)
// Codex r2: a marked reply the ledger never kept — its thread's conversation by the mark's root.
const convOf = (c) =>
  c.conv ??
  (c.threadTs
    ? (db
        .prepare('SELECT key FROM conversations WHERE key = ?')
        .get(`slack:${c.channel}:${c.threadTs}`)?.key ?? null)
    : null)
const threadOf = (conv, at) =>
  db
    .prepare(
      'SELECT m.text FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.key = ? AND m.at <= ? ORDER BY m.at'
    )
    .all(conv, at)
    .map((row) => row.text)

const sameWork = (pick, gold) =>
  !!pick &&
  (pick === gold ||
    (pick !== 'new' && gold !== 'new' && taskOfChat(core, pick) === taskOfChat(core, gold)))

const tally = {}
const debug = args.includes('--debug')
for (const c of cases) {
  db.exec('SAVEPOINT mark')
  let route
  let anchorOf = null
  let ok = false
  try {
    const conv = convOf(c)
    asOf(c.at, conv)
    const text = textOf(c)
    // The logged weak pick stands in for the model; its index on the replayed shortlist.
    // A logged fallback / none had no model answer: none here either.
    const recordedWeak =
      STRONG.has(c.logged.how) || c.logged.how === 'fallback' || c.logged.how === 'none'
        ? null
        : c.logged.target
    const answer = (short) => {
      const index = short.findIndex((chat) => chat.sessionId === recordedWeak)
      return recordedWeak === 'new' ? 'new' : index !== -1 ? String(index + 1) : null
    }
    let lastShort = []
    const resolved =
      anchorMode || dumpPath || dispatchMode
        ? routerAnchorResolve(core, {
            channel: c.channel,
            ts: c.ts,
            threadTs: c.threadTs,
            venue: c.venue === 'dm' || c.venue === 'group' ? c.venue : 'channel',
            authorId: c.authorId ?? null,
            at: c.msgAt ?? c.at
          })
        : null
    anchorOf = resolved
    route =
      resolved?.ok && anchorMode
        ? { how: 'anchor', target: resolved.target }
        : await routeHqIntake(
            {
              channel: c.channel,
              ts: c.ts,
              threadTs: c.threadTs,
              author: 'Ann',
              authorSlackId: c.authorId,
              venue: c.venue === 'dm' || c.venue === 'group' ? c.venue : 'channel',
              text,
              links: [...new Set(text.match(/https?:\/\/[^\s<>"')|]+/g) ?? [])],
              files: [],
              permalink: null,
              // Why the message's own time: the live draft carries it; the log time is the routing moment.
              at: c.msgAt ?? c.at
            },
            {
              chats: () => (lastShort = chatsAt(c.at)),
              binding: (lookup) => routerBindingFor(core, lookup),
              leadOf: (id) => pr.leadOfChat(core, id),
              workTarget: (work) => pr.routerWorkTarget(core, work),
              crumb: (lookup) => pr.routerCrumb(core, lookup),
              boundChat: (key) => pr.routerBoundChat(core, key),
              history: (id) => pr.routerAuthorHistory(core, id),
              topics: (lookup) => routerPersonTopics(core, lookup),
              thread: async (channel, threadTs) =>
                conv === `slack:${channel}:${threadTs}` ? threadOf(conv, c.at) : null,
              waitsOn: (slackUserId) => {
                const out = new Map()
                for (const w of db
                  .prepare(
                    "SELECT w.agent_session_id AS sid, w.title FROM waitings w JOIN people p ON p.id = w.person_id WHERE p.slack_user_id = ? AND w.direction = 'on-them' AND w.status = 'open' AND w.agent_session_id IS NOT NULL"
                  )
                  .all(slackUserId)) {
                  const chat = liveChatOf(core, w.sid)
                  out.set(chat, [...(out.get(chat) ?? []), w.title])
                }
                return out
              },
              jev: async (body) => {
                const keys = Object.keys(body.questions.target.criteria)
                const short = keys
                  .filter((k) => k !== 'new')
                  .map((k) =>
                    lastShort.find((chat) =>
                      body.questions.target.criteria[k].includes(`#${chat.sessionId}`)
                    )
                  )
                  .filter(Boolean)
                const choice = answer(short)
                return choice ? { answers: { target: { choice } } } : null
              },
              fallback: async () => ({ ok: false, error: 'replay: no model' }),
              now: () => c.at
            }
          )
    const ownerDecided = c.gold && c.label !== 'gone-bound' && !routerOnly(c)
    dispatchTally.owner += dispatchMode && ownerDecided ? 1 : 0
    let sendRoute = route
    if (dispatchMode && WEAK.has(route.how) && ownerDecided) {
      const venue = c.venue === 'dm' || c.venue === 'group' ? c.venue : 'channel'
      const call = routerDispatch(core, resolved, { at: c.msgAt ?? c.at, venue })
      // Why the live gate too: a send stands only if the router could offer the target for this text
      // (tabs are unknown in a replay: every candidate counts as having one).
      const candidates = chatsAt(c.at)
      const text = [textOf(c) || '', ...(conv ? threadOf(conv, c.at) : [])].join('\n')
      const dispatched = call.auto
        ? hqRouterDispatchRoute(
            route,
            call,
            candidates,
            text,
            new Set(candidates.map((chat) => chat.sessionId))
          )
        : route
      const gated = call.auto && dispatched.how === 'anchor'
      sendRoute = dispatched
      if (call.auto && !gated) {
        dispatchTally.card += 1
        dispatchTally.whyNot.unoffered = (dispatchTally.whyNot.unoffered ?? 0) + 1
      } else if (call.auto) {
        dispatchTally.sent += 1
        dispatchTally.right += sameWork(call.target, c.gold) ? 1 : 0
        if (debug) {
          console.log(
            'DISPATCH',
            c.key,
            sameWork(call.target, c.gold) ? 'RIGHT' : 'WRONG',
            call.why
          )
        }
      } else {
        dispatchTally.card += 1
        dispatchTally.whyNot[call.whyNot] = (dispatchTally.whyNot[call.whyNot] ?? 0) + 1
      }
    }
    if (dispatchMode && ownerDecided && marked(c)) {
      sendTally.marks += 1
      const venue = c.venue === 'dm' || c.venue === 'group' ? c.venue : 'channel'
      const hintTarget = resolved ? anchorProofTarget(resolved, venue) : null
      const anchor =
        noQuestionProof && sendRoute.how === 'question'
          ? { target: sendRoute.target, why: 'replay: T6 off' }
          : resolved?.why
            ? { target: hintTarget, why: resolved.why }
            : undefined
      const done = withSendFirst(
        withAutoGate(
          anchor ? { ...sendRoute, anchor } : sendRoute,
          {},
          { autoRecords: () => new Map() },
          c.at
        ),
        true,
        {}
      )
      if (done.auto || done.sendFirst === true) {
        const right = sameWork(done.target, c.gold)
        sendTally.sent += 1
        sendTally.right += right ? 1 : 0
        const row = (sendTally.byHow[done.how] ??= { n: 0, right: 0 })
        row.n += 1
        row.right += right ? 1 : 0
        if (debug || !right) {
          console.log(
            'SEND',
            c.key,
            right ? 'RIGHT' : 'WRONG',
            done.how,
            'gold',
            c.gold.slice(0, 8),
            'pick',
            String(done.target).slice(0, 8)
          )
        }
      }
    }
    if (dumpPath) {
      const st = (id) =>
        id && id !== 'new'
          ? (db
              .prepare(
                'SELECT state, closed_at, last_activity_at, opened_at FROM sessions WHERE session_id = ?'
              )
              .get(id) ?? null)
          : null
      const msgAt = c.msgAt ?? c.at
      const waits = c.authorId
        ? db
            .prepare(
              "SELECT w.agent_session_id AS sid, w.created_at AS at FROM waitings w JOIN people p ON p.id = w.person_id WHERE p.slack_user_id = ? AND w.direction = 'on-them' AND w.status = 'open' AND w.agent_session_id IS NOT NULL"
            )
            .all(c.authorId)
            .map((w) => {
              const chat = liveChatOf(core, w.sid)
              return {
                chat,
                age: msgAt - w.at,
                good: sameWork(chat, c.gold),
                anchorSame: resolved?.ok ? sameWork(chat, resolved.target) : null
              }
            })
        : []
      dumped.push({
        waits,
        textLen: (textOf(c) || '').length,
        key: c.key,
        label: c.label,
        gold: c.gold,
        venue: c.venue,
        conv: !!c.conv,
        threadTs: c.threadTs,
        route: { how: route.how, target: route.target, ok: sameWork(route.target, c.gold) },
        anchor: resolved
          ? {
              ok: resolved.ok,
              reason: resolved.ok ? null : resolved.reason,
              target: resolved.ok ? resolved.target : null,
              revive: resolved.ok ? resolved.revive : null,
              via: resolved.anchor?.via ?? null,
              age: resolved.anchor ? msgAt - resolved.anchor.at : null,
              replyToOurs: !!resolved.anchor && c.threadTs === resolved.anchor.ts,
              chain: resolved.ok ? resolved.chain.map((x) => x.kind) : [],
              cands: resolved.ok ? [] : resolved.candidates,
              good: resolved.ok ? sameWork(resolved.target, c.gold) : null,
              agree: resolved.ok ? sameWork(resolved.target, route.target) : null,
              tstate: resolved.ok ? st(resolved.target) : null,
              sender: resolved.ok ? st(resolved.chain[0].chat) : null,
              senderId: resolved.ok ? resolved.chain[0].chat : null,
              msgAt
            }
          : null
      })
    }
  } finally {
    // Why inside the snapshot: a later handoff may join two works that were apart at the mark.
    ok = route ? sameWork(route.target, c.gold) : false
    db.exec('ROLLBACK TO mark')
    db.exec('RELEASE mark')
  }
  const how = route.how === 'none' ? 'fallback' : route.how
  // Why with `--anchor` only the resolver is strong: the line is its share where it answered (T3 brief).
  const kind = (anchorMode ? how === 'anchor' : STRONG.has(how)) ? 'strong' : 'weak'
  // Why gone apart: the thread's chat now is a weak gold (it may be a later send of the same thread);
  // the REPLAY line counts only the owner's own outcome (confirmed / corrected / corrected-new).
  const owner = c.label !== 'gone-bound'
  const ledger = c.conv ? 'ledger' : 'no-ledger'
  const none = anchorOf && !anchorOf.ok ? [`none:${anchorOf.reason}`] : []
  for (const bucket of owner
    ? [how, kind, 'all', `${kind}:${ledger}`, ...none]
    : [`gone:${kind}`, 'gone:all', ...none.map((b) => `gone:${b}`)]) {
    tally[bucket] ??= { n: 0, ok: 0 }
    tally[bucket].n += 1
    tally[bucket].ok += ok ? 1 : 0
  }
  if (debug) {
    console.log(
      c.key,
      c.label,
      how,
      ok ? 'OK' : 'MISS',
      'gold',
      c.gold.slice(0, 8),
      'pick',
      String(route.target).slice(0, 8),
      anchorOf
        ? (anchorOf.ok ? (anchorOf.revive ? 'revive ' : '') : `none:${anchorOf.reason} `) +
            anchorOf.why
        : ''
    )
  }
}
const share = (b) => (tally[b]?.n ? (tally[b].ok / tally[b].n).toFixed(2) : 'n/a')
console.log(`REPLAY strong=${share('strong')} weak=${share('weak')} n=${tally.all?.n ?? 0}`)
if (anchorMode) {
  // Coverage: the share of the owner's 👾 the resolver answered without a model.
  const answered = tally.anchor?.n ?? 0
  const all = tally.all?.n ?? 0
  console.log(`COVERAGE anchor=${answered}/${all} (${all ? (answered / all).toFixed(2) : 'n/a'})`)
}
if (dispatchMode) {
  const { sent, right, card, owner, whyNot } = dispatchTally
  const precision = sent ? (right / sent).toFixed(2) : 'n/a'
  console.log(`REPLAY auto_precision=${precision} auto=${sent}/${owner} card=${card}`)
  console.log(`DISPATCH right=${right} card_why=${JSON.stringify(whyNot)}`)
  // Router v4 T6: all sends by itself (strong send-first + the dispatcher), not the cards.
  const all = sendTally.sent ? (sendTally.right / sendTally.sent).toFixed(2) : 'n/a'
  console.log(
    `REPLAY sends auto_precision=${all} auto=${sendTally.sent}/${sendTally.marks}${noQuestionProof ? ' (T6 off)' : ''}`
  )
  console.log(`SENDS by_how=${JSON.stringify(sendTally.byHow)}`)
}
for (const [name, { n, ok }] of Object.entries(tally).sort((a, b) => b[1].n - a[1].n)) {
  console.log(`class ${name} n=${n} ok=${ok} share=${share(name)}`)
}
if (dumpPath) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(dumpPath, `${dumped.map((row) => JSON.stringify(row)).join('\n')}\n`)
}
core.close()
await new Promise((resolve) => process.stdout.write('', resolve))
