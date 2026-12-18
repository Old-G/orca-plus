import type { DatabaseSync } from 'node:sqlite'
import { countRouterDay, routerScore, type RouterDayRow } from '../src/shared/hq-router-day-count'
import {
  HQ_ROUTER_RULES,
  routingToken,
  type RouteSnapshot
} from '../src/main/hq-today/hq-router-observe'
import type { ReplayWindow } from './hq-router-replay-window'

export { measureChoices } from '../src/shared/hq-router-day-count'

type Logged = Omit<RouterDayRow, 'chosenOpenedAt' | 'lastSend'> & {
  top: string
  auto: number
  chosenAt: number | null
  outcomeAt: number | null
  targetTask: string | null
  chosenTask: string | null
}
type Handoff = { key: string; chat: string; via: string; at: number; off: number | null }
type RouteEvent = {
  key: string
  at: number
  how: string
  target: string
  top: string
  auto: number
}

function ids(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && !!v)
      : []
  } catch {
    return []
  }
}

export function measuredDay(db: DatabaseSync, window: ReplayWindow) {
  const { from, to } = window
  const has = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  const events = has('chat_events')
  const sends = has('router_sends')
  const marks = has('slack_ai_marks')
  const sessions = has('sessions')
  const logged = db
    .prepare(`SELECT key, at, how, target, top, auto, chosen, chosen_at AS chosenAt,
    outcome, outcome_at AS outcomeAt, reason, target_task AS targetTask, chosen_task AS chosenTask
    FROM router_log WHERE at >= ? AND at < ? ORDER BY at, key`)
    .all(from, to) as Logged[]
  const stream = events
    ? (db
        .prepare(`SELECT ref AS key, at, json_extract(detail,'$.how') AS how,
    json_extract(detail,'$.target') AS target, json_extract(detail,'$.top') AS top,
    json_extract(detail,'$.auto') AS auto FROM chat_events
    WHERE kind='route' AND at >= ? AND at < ? AND json_valid(detail) ORDER BY at,id`)
        .all(from, to) as RouteEvent[])
    : []
  const offered = new Map(stream.filter((r) => !!r.target && !!r.how).map((r) => [r.key, r]))
  const choices = events
    ? db
        .prepare(`SELECT ref AS key, session_id AS chat, at,
    CASE WHEN json_valid(detail) THEN json_extract(detail,'$.reason') END AS reason FROM chat_events
    WHERE kind='owner_choice' AND at >= ? AND at < ? AND session_id IS NOT NULL
    ORDER BY at,id`)
        .all(from, to)
    : []
  const sent = sends
    ? (db
        .prepare(`SELECT key, chat, 'router' AS via, at, refused_at AS off
    FROM router_sends WHERE at >= ? AND at < ? ORDER BY at,rowid`)
        .all(from, to) as Handoff[])
    : []
  const taken = marks
    ? (db
        .prepare(`SELECT 'slack:'||channel||':'||ts AS key, chat, via, at, off_at AS off
    FROM slack_ai_marks WHERE at >= ? AND at < ? AND via IN ('owner','router') ORDER BY at,rowid`)
        .all(from, to) as Handoff[])
    : []
  const opened = sessions
    ? db.prepare(`SELECT opened_at AS opened FROM sessions WHERE session_id
    IN (?1,'claude_'||replace(?1,'-','_'),'codex_'||replace(?1,'-','_')) AND opened_at < ?2`)
    : null
  const launches = events
    ? db
        .prepare(
          "SELECT session_id AS chat, at FROM chat_events WHERE kind = 'launch' AND at >= ? AND at < ?"
        )
        .all(from, to)
    : []
  const launched = new Set<string>()
  const starts = new Set<string>()
  const rows = logged.map((log) => {
    // router_log can replace an open proposal without moving its original timestamp.
    const route = offered.get(log.key)
    const at = route?.at ?? log.at
    const assignments = [...sent, ...taken]
      .filter((r) => r.key === log.key && r.at >= log.at)
      .sort((a, b) => a.at - b.at)
    const active = (r: Handoff) => r.off === null || r.off >= to
    const owner = assignments.filter((r) => r.via === 'owner')
    const owners = owner.filter(active)
    const decisions = choices.filter((r) => r.key === log.key && Number(r.at) >= at && !!r.chat)
    const last = decisions.at(-1)
    const visible = log.outcomeAt !== null && log.outcomeAt >= at && log.outcomeAt < to
    const outcome = visible ? log.outcome : last ? 'sent' : null
    const loggedChoice =
      visible && log.chosenAt !== null && log.chosenAt >= at && log.chosenAt < to
        ? log.chosen
        : null
    const chosen = loggedChoice ?? (last ? String(last.chat) : null)
    const reason = visible ? log.reason : typeof last?.reason === 'string' ? last.reason : null
    const decidedAt = visible ? (log.outcomeAt ?? to) : Number(last?.at ?? to)
    const auto = route?.auto ?? log.auto
    const explicit =
      !!chosen &&
      (reason === 'ok' ||
        reason === 'wrong-chat' ||
        (!auto &&
          !reason?.startsWith('no-chat-') &&
          !reason?.startsWith('not-mine') &&
          (outcome === 'sent' || outcome === 'other' || outcome === 'paste')))
    const first = decisions.length ? String(decisions[0].chat) : explicit ? chosen : null
    const latest =
      owners.length === 1
        ? owners[0].chat
        : owner.length || outcome === 'cancelled'
          ? null
          : last
            ? String(last.chat)
            : first
    const openedAt = (id: string | null) =>
      id && opened ? Number(opened.get(id, to)?.opened) || null : null
    const chosenOpenedAt = openedAt(chosen)
    const target = route?.target ?? log.target
    const initial = first ?? chosen
    const startTime = openedAt(initial)
    const initialAt = decisions.length ? Number(decisions[0].at) : (log.chosenAt ?? to)
    const started = !!initial && !!startTime && startTime > at && startTime <= initialAt
    if (started && initial) {
      starts.add(initial)
    }
    if (
      initial &&
      launches.some((r) => r.chat === initial && Number(r.at) >= at && Number(r.at) <= initialAt)
    ) {
      launched.add(initial)
    }
    const actual = assignments[0]?.chat ?? null
    const holder = [...new Set(assignments.filter(active).map((a) => a.chat))]
    return {
      key: log.key,
      at,
      how: route?.how ?? log.how,
      target,
      chosen,
      outcome,
      reason,
      chosenOpenedAt,
      lastSend:
        sent.findLast((r) => r.key === log.key && active(r) && r.at >= log.at && r.at <= decidedAt)
          ?.chat ?? null,
      first,
      latest,
      started,
      actual,
      via: assignments[0]?.via ?? null,
      top: ids(route?.top ?? log.top),
      event: !!route,
      holder: holder.length === 1 ? holder[0] : null,
      reassigned: new Set([...owner, ...decisions].map((r) => r.chat)).size > 1,
      ambiguous: holder.length > 1,
      stale:
        (!!log.outcome && !outcome && (log.outcomeAt ?? 0) < to) ||
        (!!outcome && !!log.chosen && !chosen),
      latency: assignments.length ? assignments[0].at - log.at : null,
      targetTask: target === log.target ? log.targetTask : null,
      chosenTask: first && loggedChoice === first ? log.chosenTask : null
    }
  })
  const { changes, ...counters } = countRouterDay(rows)
  const fixes = events
    ? db
        .prepare(`SELECT DISTINCT ref FROM chat_events
    WHERE kind='route_fix' AND at >= ? AND at < ?`)
        .all(from, to)
    : []
  const corrected = new Set(changes.map((r) => r.row.key))
  return {
    rows,
    counters,
    sources: { events, marks, sends, sessions },
    openedAfterDecision: sessions ? starts.size : null,
    confirmedLaunches: events ? launched.size : null,
    routerSends: sent.length,
    refusals: sent.filter((s) => s.off !== null && s.off < to).length,
    fixes: fixes.length,
    fixesNotCounted: fixes.filter((r) => !corrected.has(String(r.ref))).length
  }
}

type Result = ReturnType<typeof measuredDay>['rows'][number]
export function compareSnapshots(
  rows: Result[],
  text: string,
  secret: string,
  window: ReplayWindow
) {
  const matched = new Map<string, RouteSnapshot>()
  const conflicts = new Set<string>()
  const id = (chat: string) => (chat === 'new' ? chat : routingToken(secret, chat))
  const keys = new Map(rows.map((row) => [routingToken(secret, row.key), row]))
  let invalid = 0
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    try {
      const snapshot: RouteSnapshot = JSON.parse(line)
      if (snapshot.at < window.from || snapshot.at >= window.to) {
        continue
      }
      const row = keys.get(snapshot.event)
      if (
        !row ||
        row.at !== snapshot.at ||
        snapshot.rules !== HQ_ROUTER_RULES ||
        snapshot.selected !== id(row.target) ||
        !Array.isArray(snapshot.candidates) ||
        !Array.isArray(snapshot.shortlist) ||
        snapshot.shortlist.some((value) => !snapshot.candidates.includes(value)) ||
        typeof snapshot.how !== 'string' ||
        ['none', 'fallback'].includes(snapshot.how) !== (snapshot.proposed === null) ||
        (snapshot.proposed !== null && !snapshot.proposed) ||
        (snapshot.proposed &&
          snapshot.proposed !== 'new' &&
          !snapshot.candidates.includes(snapshot.proposed))
      ) {
        invalid++
        continue
      }
      const previous = matched.get(row.key)
      if (
        conflicts.has(row.key) ||
        (previous && JSON.stringify(previous) !== JSON.stringify(snapshot))
      ) {
        matched.delete(row.key)
        conflicts.add(row.key)
        invalid++
        continue
      }
      matched.set(row.key, snapshot)
    } catch {
      invalid++
    }
  }
  const observations = rows.flatMap((r) => {
    const snapshot = matched.get(r.key)
    return snapshot ? [{ r, snapshot }] : []
  })
  return {
    invalid,
    matched: matched.size,
    unavailable: rows.length - matched.size,
    coverage: routerScore(
      observations.map(({ r, snapshot }) =>
        r.first && !r.started && r.first !== 'new'
          ? snapshot.candidates.includes(routingToken(secret, r.first))
          : null
      )
    ),
    shortlist: routerScore(
      observations.map(({ r, snapshot }) =>
        r.first && !r.started && r.first !== 'new' && snapshot.shortlist.length
          ? snapshot.shortlist.includes(routingToken(secret, r.first))
          : null
      )
    ),
    proposedFirst: routerScore(
      observations.map(({ r, snapshot }) =>
        r.first && snapshot.proposed ? snapshot.proposed === id(r.first) : null
      )
    ),
    proposedFinal: routerScore(
      observations.map(({ r, snapshot }) =>
        r.latest && snapshot.proposed ? snapshot.proposed === id(r.latest) : null
      )
    )
  }
}
