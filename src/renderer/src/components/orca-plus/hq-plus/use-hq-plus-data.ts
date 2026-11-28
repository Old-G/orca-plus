// Custom build (hq-plus-ui): what the HQ+ screen reads — the week's journal with its chats and the bell's
// decisions, the open waits and people, the dispatcher's view of the chats, the day's numbers and the
// automations still to run today — each reread on a pulse write that may change it, all on a timer.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { HqSessionsResult } from '../../../../../shared/hq-sessions'
import { isHqChatLinksResult, type HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { PulseEntity, PulsePerson, PulseWaiting } from '../../../../../shared/pulse-types'
import {
  pulseBellChangeTouches,
  readPulseBellChange,
  type PulseBellChange
} from '../../../../../shared/pulse-bell-change'
import type { HqFeedDeltaCopy } from '../../../../../shared/hq-feed-delta'
import { readHqPlusFeed, type HqPlusFeedRead } from './hq-plus-feed-read'
import {
  HQ_PLUS_FEED_WINDOW_MS,
  type HqFeedResult,
  type HqPlusScreenStats
} from '../../../../../shared/hq-plus-screen'
import { hqPlusDayStart } from '../../../../../shared/hq-plus-log'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  isHqFeed,
  isHqScreenStats,
  isHqSessionsResult,
  isPulsePeople,
  isPulseWaitings,
  readUpcomingAutomations,
  type HqPlusUpcoming
} from '../../../../../shared/hq-plus-rpc-readers'

const RELOAD_MS = 20_000

/** Custom build (p1c-feed-delta): the screen's reads, each reread only on a write that may change it. */
export type HqPlusRead =
  | 'feed'
  | 'waits'
  | 'people'
  | 'sessions'
  | 'stats'
  | 'upcoming'
  | 'chatLinks'

const ACTIVITY: readonly PulseEntity[] = ['journal', 'inbox', 'conversation', 'waiting']
// Why: null — no pulse write changes it (the automations); the 20 s timer rereads it.
const READ_ENTITIES: Record<HqPlusRead, readonly PulseEntity[] | null> = {
  feed: ACTIVITY,
  waits: ['waiting'],
  people: ['person', 'waiting'],
  sessions: ACTIVITY,
  stats: ACTIVITY,
  upcoming: null,
  chatLinks: ACTIVITY
}
const ALL_READS = Object.keys(READ_ENTITIES) as HqPlusRead[]
/** A read this pass left alone. */
const SKIPPED = Symbol('skipped')

/** Which reads a bell change may concern; no change (the timer, a button) — all of them. */
export function hqPlusReadsFor(change?: PulseBellChange | null): HqPlusRead[] {
  if (!change || !change.entities) {
    return ALL_READS
  }
  return ALL_READS.filter((read) => {
    const wanted = READ_ENTITIES[read]
    return wanted !== null && pulseBellChangeTouches(change, wanted)
  })
}

export type HqPlusData = {
  feed: HqFeedResult | null
  waits: PulseWaiting[]
  people: PulsePerson[]
  sessions: HqSessionsResult | null
  stats: HqPlusScreenStats | null
  upcoming: HqPlusUpcoming[]
  /** Custom build (hq-plus-chat-tree): which chat started which, for «By work». */
  chatLinks: HqChatLinksResult | null
  error: string | null
  reload: () => void
}

/**
 * Custom build (hq-plus-feed-trim, owner 13.11): the same answer again sets nothing, so the screen does
 * not redraw a week of rows on every pulse write. `skip` names fields that change on every call.
 */
export function hqPlusSameAs(
  last: { current: Map<string, string> },
  key: string,
  value: unknown,
  skip?: string
): boolean {
  const text = JSON.stringify(
    value,
    skip ? (field, inner) => (field === skip ? undefined : inner) : undefined
  )
  if (last.current.get(key) === text) {
    return true
  }
  last.current.set(key, text)
  return false
}

async function call(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const response = await window.api.runtime.call(params ? { method, params } : { method })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

export function useHqPlusData(): HqPlusData {
  const [feed, setFeed] = useState<HqFeedResult | null>(null)
  const [waits, setWaits] = useState<PulseWaiting[]>([])
  const [people, setPeople] = useState<PulsePerson[]>([])
  const [sessions, setSessions] = useState<HqSessionsResult | null>(null)
  const [stats, setStats] = useState<HqPlusScreenStats | null>(null)
  const [upcoming, setUpcoming] = useState<HqPlusUpcoming[]>([])
  const [chatLinks, setChatLinks] = useState<HqChatLinksResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const seen = useRef(new Map<string, string>())
  // Why: pulse writes come every few seconds and a read takes a while; overlapping reads only
  // queued behind each other, so one runs at a time and a request during it runs once after.
  const running = useRef(false)
  const pending = useRef(new Set<HqPlusRead>())
  const failed = useRef(new Set<HqPlusRead>())
  const feedCopy = useRef<HqFeedDeltaCopy | null>(null)
  const drainRef = useRef<() => void>(() => {})

  const drain = useCallback(() => {
    if (running.current || pending.current.size === 0) {
      return
    }
    running.current = true
    const reads = new Set(pending.current)
    pending.current.clear()
    const skip = Promise.resolve(SKIPPED)
    const when = (read: HqPlusRead, run: () => Promise<unknown>): Promise<unknown> =>
      reads.has(read) ? run() : skip
    const now = Date.now()
    const since = now - HQ_PLUS_FEED_WINDOW_MS
    // Why: one slot per read, in ALL_READS order — the failed-read retry below maps them back by index.
    void Promise.allSettled([
      // Why: the feed draws no bell item raised and settled before the day began; those stay home.
      when('feed', () =>
        readHqPlusFeed(call, { since, settledSince: hqPlusDayStart(now) }, feedCopy.current)
      ),
      when('waits', () => call('pulse.listWaitings', { status: 'open' })),
      when('people', () => call('pulse.listPeople')),
      when('sessions', () => call('hq.sessions')),
      when('stats', () => call('hq.screenStats', {})),
      when('upcoming', () => call('automation.list', {})),
      when('chatLinks', () => call('hq.chatLinks', {}))
    ])
      .then(
        ([
          nextFeed,
          nextWaits,
          nextPeople,
          nextSessions,
          nextStats,
          nextAutomations,
          nextLinks
        ]) => {
          if (!alive.current) {
            return
          }
          // Why: a read that failed is asked again with the next write of any kind, as before P1c.
          ;[
            nextFeed,
            nextWaits,
            nextPeople,
            nextSessions,
            nextStats,
            nextAutomations,
            nextLinks
          ].forEach((settled, index) => {
            if (settled.status === 'rejected') {
              failed.current.add(ALL_READS[index])
            }
          })
          const changed = (key: string, value: unknown, skipField?: string): boolean =>
            value !== SKIPPED && !hqPlusSameAs(seen, key, value, skipField)
          if (nextFeed.status === 'fulfilled') {
            const read = nextFeed.value as HqPlusFeedRead | typeof SKIPPED
            if (read !== SKIPPED && read.kind === 'delta') {
              // Why: an unchanged feed is the same copy; setting it again would redraw nothing anyway.
              if (read.copy !== feedCopy.current) {
                feedCopy.current = read.copy
                setFeed(isHqFeed(read.copy.result) ? read.copy.result : null)
              }
            } else if (read !== SKIPPED && changed('feed', read.value, 'now')) {
              feedCopy.current = null
              setFeed(isHqFeed(read.value) ? read.value : null)
            }
            setError(null)
          } else {
            setError(
              String(nextFeed.reason instanceof Error ? nextFeed.reason.message : nextFeed.reason)
            )
          }
          if (nextWaits.status === 'fulfilled' && changed('waits', nextWaits.value)) {
            setWaits(isPulseWaitings(nextWaits.value) ? nextWaits.value : [])
          }
          if (nextPeople.status === 'fulfilled' && changed('people', nextPeople.value)) {
            setPeople(isPulsePeople(nextPeople.value) ? nextPeople.value : [])
          }
          if (nextSessions.status === 'fulfilled' && changed('sessions', nextSessions.value)) {
            setSessions(isHqSessionsResult(nextSessions.value) ? nextSessions.value : null)
          }
          if (
            nextStats.status === 'fulfilled' &&
            isHqScreenStats(nextStats.value) &&
            changed('stats', nextStats.value)
          ) {
            setStats(nextStats.value)
          }
          if (nextAutomations.status === 'fulfilled' && nextAutomations.value !== SKIPPED) {
            const upcomingNext = readUpcomingAutomations(nextAutomations.value, Date.now())
            if (changed('upcoming', upcomingNext)) {
              setUpcoming(upcomingNext)
            }
          }
          // Why: an older host has no links; the tree then lists every chat flat.
          if (
            nextLinks.status === 'fulfilled' &&
            isHqChatLinksResult(nextLinks.value) &&
            changed('chatLinks', nextLinks.value)
          ) {
            setChatLinks(nextLinks.value)
          }
        }
      )
      .finally(() => {
        running.current = false
        // Why: what was asked for during the read runs once after it.
        if (alive.current) {
          drainRef.current()
        }
      })
  }, [])
  drainRef.current = drain

  // Why: setInterval and a button pass no change (or an event) — anything that is not one rereads all.
  const reload = useCallback(
    (change?: unknown) => {
      for (const read of [...hqPlusReadsFor(readPulseBellChange(change)), ...failed.current]) {
        pending.current.add(read)
      }
      failed.current.clear()
      drain()
    },
    [drain]
  )

  useEffect(() => {
    alive.current = true
    const queued = pending.current
    reload()
    const timer = setInterval(reload, RELOAD_MS)
    // Why: the paired web client has no bell bridge; the timer alone keeps it fresh there.
    const unsubscribe = isWebClientLocation() ? () => {} : window.api.pulseBell.onChanged(reload)
    return () => {
      alive.current = false
      queued.clear()
      clearInterval(timer)
      unsubscribe()
    }
  }, [reload])

  return { feed, waits, people, sessions, stats, upcoming, chatLinks, error, reload }
}

/** One runtime call from the screen's buttons; the error text is the method's own. */
export async function hqPlusCall(
  method: string,
  params: Record<string, unknown>
): Promise<{ ok: true; result: unknown } | { ok: false; message: string }> {
  try {
    return { ok: true, result: await call(method, params) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
