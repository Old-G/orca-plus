// Custom build (hq-plus-ui): what the HQ+ screen reads — the week's journal with its chats and the bell's
// decisions, the open waits and people, the dispatcher's view of the chats, the day's numbers and the
// automations still to run today — each reread on a pulse write that may change it, all on a timer.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { HqSessionsResult } from '../../../../../shared/hq-sessions'
import { isHqChatLinksResult, type HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { PulsePerson, PulseWaiting } from '../../../../../shared/pulse-types'
import { readPulseBellChange } from '../../../../../shared/pulse-bell-change'
import type { HqFeedDeltaCopy } from '../../../../../shared/hq-feed-delta'
import {
  ALL_READS,
  hqPlusReadWait,
  hqPlusReadsFor,
  hqPlusSameAs,
  type HqPlusRead
} from './hq-plus-data-reads'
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
/** A read this pass left alone. */
const SKIPPED = Symbol('skipped')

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

async function call(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const response = await window.api.runtime.call(params ? { method, params } : { method })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

export function useHqPlusData(
  room?: string | null,
  leadTitleRoom?: string | null,
  enabled = true
): HqPlusData {
  const scope = useRef(room)
  const titleRoom = useRef(leadTitleRoom)
  const [feed, setFeed] = useState<HqFeedResult | null>(null)
  const [waits, setWaits] = useState<PulseWaiting[]>([])
  const [people, setPeople] = useState<PulsePerson[]>([])
  const [sessions, setSessions] = useState<HqSessionsResult | null>(null)
  const [stats, setStats] = useState<HqPlusScreenStats | null>(null)
  const [upcoming, setUpcoming] = useState<HqPlusUpcoming[]>([])
  const [chatLinks, setChatLinks] = useState<{
    room: string | null | undefined
    value: HqChatLinksResult
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(enabled)
  const seen = useRef(new Map<string, string>())
  // Why: pulse writes come every few seconds and a read takes a while; overlapping reads only
  // queued behind each other, so one runs at a time and a request during it runs once after.
  const running = useRef(false)
  const pending = useRef(new Set<HqPlusRead>())
  const failed = useRef(new Set<HqPlusRead>())
  const feedCopy = useRef<HqFeedDeltaCopy | null>(null)
  const drainRef = useRef<(atOnce?: boolean) => void>(() => {})
  const lastStart = useRef(0)
  const gapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Why: a button pressed during a read still reads at once after it, not after the gap.
  const urgent = useRef(false)

  const drain = useCallback((atOnce?: boolean) => {
    if (!alive.current) {
      return
    }
    if (running.current) {
      urgent.current ||= atOnce === true
      return
    }
    if (pending.current.size === 0) {
      return
    }
    // Why (c6b-hq-read-gap): a hidden window reads nothing; it catches up when shown again.
    if (!atOnce && typeof document !== 'undefined' && document.hidden) {
      return
    }
    const wait = atOnce ? 0 : hqPlusReadWait(lastStart.current, Date.now())
    if (wait > 0) {
      gapTimer.current ??= setTimeout(() => {
        gapTimer.current = null
        if (alive.current) {
          drainRef.current()
        }
      }, wait)
      return
    }
    if (gapTimer.current) {
      clearTimeout(gapTimer.current)
      gapTimer.current = null
    }
    running.current = true
    lastStart.current = Date.now()
    const headquartersRoom = scope.current
    const requestedTitleRoom = titleRoom.current
    const reads = new Set(pending.current)
    pending.current.clear()
    const skip = Promise.resolve(SKIPPED)
    const when = (read: HqPlusRead, run: () => Promise<unknown>): Promise<unknown> =>
      reads.has(read) && (headquartersRoom === undefined || read === 'feed') ? run() : skip
    const now = Date.now()
    const since = now - HQ_PLUS_FEED_WINDOW_MS
    // Why: one slot per read, in ALL_READS order — the failed-read retry below maps them back by index.
    void Promise.allSettled([
      // Why: the feed draws no bell item raised and settled before the day began; those stay home.
      when('feed', () =>
        headquartersRoom !== undefined
          ? call('hq.feed', { headquarters: { room: headquartersRoom } }).then((value) => ({
              kind: 'whole',
              value
            }))
          : readHqPlusFeed(call, { since, settledSince: hqPlusDayStart(now) }, feedCopy.current)
      ),
      when('waits', () => call('pulse.listWaitings', { status: 'open' })),
      when('people', () => call('pulse.listPeople')),
      when('sessions', () => call('hq.sessions')),
      when('stats', () => call('hq.screenStats', {})),
      when('upcoming', () => call('automation.list', {})),
      when('chatLinks', () => call('hq.chatLinks', { leadTitleRoom: requestedTitleRoom }))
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
            requestedTitleRoom === titleRoom.current &&
            changed('chatLinks', [requestedTitleRoom, nextLinks.value])
          ) {
            setChatLinks({ room: requestedTitleRoom, value: nextLinks.value })
          }
        }
      )
      .finally(() => {
        running.current = false
        // Why: what was asked for during the read runs once after it.
        if (alive.current) {
          const next = urgent.current
          urgent.current = false
          drainRef.current(next)
        }
      })
  }, [])
  drainRef.current = drain

  // Why: setInterval and a button pass no change (or an event) — anything that is not one rereads all.
  const queue = useCallback(
    (change: unknown, now: boolean) => {
      for (const read of [...hqPlusReadsFor(readPulseBellChange(change)), ...failed.current]) {
        pending.current.add(read)
      }
      failed.current.clear()
      drain(now)
    },
    [drain]
  )
  // Why: the screen's buttons read at once; the bell and the timer go through the gap.
  const reload = useCallback((change?: unknown) => queue(change, true), [queue])
  const onWrite = useCallback((change?: unknown) => queue(change, false), [queue])

  useEffect(() => {
    if (enabled && titleRoom.current !== leadTitleRoom) {
      titleRoom.current = leadTitleRoom
      pending.current.add('chatLinks')
      drain(true)
    }
  }, [drain, leadTitleRoom, enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    alive.current = true
    const queued = pending.current
    // A quick layout round trip should still respect the pulse read gap.
    if (seen.current.has('chatLinks') && !pending.current.has('chatLinks')) {
      onWrite()
    } else {
      reload()
    }
    const timer = setInterval(() => onWrite(), RELOAD_MS)
    // Why: the paired web client has no bell bridge; the timer alone keeps it fresh there.
    const unsubscribe = isWebClientLocation() ? () => {} : window.api.pulseBell.onChanged(onWrite)
    const onShown = (): void => {
      if (!document.hidden) {
        onWrite()
      }
    }
    document.addEventListener('visibilitychange', onShown)
    return () => {
      alive.current = false
      queued.clear()
      clearInterval(timer)
      if (gapTimer.current) {
        clearTimeout(gapTimer.current)
        gapTimer.current = null
      }
      document.removeEventListener('visibilitychange', onShown)
      unsubscribe()
    }
  }, [reload, onWrite, enabled])

  return {
    feed,
    waits,
    people,
    sessions,
    stats,
    upcoming,
    chatLinks: chatLinks && chatLinks.room === leadTitleRoom ? chatLinks.value : null,
    error,
    reload
  }
}

/** One runtime call from the screen's buttons; the error text is the method's own. */
export async function hqPlusCall(
  method: string,
  params: Record<string, unknown>
): Promise<{ ok: true; result: unknown } | { ok: false; message: string }> {
  try {
    return { ok: true, result: await call(method, params) }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
