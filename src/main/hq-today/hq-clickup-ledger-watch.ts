import { hqReaderInterval } from './hq-reader-interval'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { onClickUpTaskMail } from './hq-clickup-mail-watch'
import {
  runHqClickUpLedgerReader,
  type HqClickUpLedgerDeps,
  type HqClickUpLedgerState
} from './hq-clickup-ledger-reader'

export const HQ_CLICKUP_LEDGER_POLL_MS = 5 * 60_000
const FIRST_POLL_MS = 90_000

/** Reads every five minutes while the ledger is on; a missing ClickUp connection just skips. */
export function startHqClickUpLedgerReader(
  enabled: () => boolean,
  reader: () => HqClickUpLedgerDeps,
  health: HqReaderHealth
): () => void {
  let state: HqClickUpLedgerState = { lastLookAt: null }
  let current: (() => boolean) | undefined
  const talked = new Map<string, string>()
  const urgent = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let stopped = false
  let due = false
  let last = 0
  function schedule() {
    if (timer || running || stopped) {
      return
    }
    timer = setTimeout(
      () => {
        timer = undefined
        void drain()
      },
      Math.max(1500, last + 30_000 - Date.now())
    )
    timer.unref?.()
  }
  async function drain() {
    if (stopped || running) {
      return
    }
    if (last && Date.now() >= last && Date.now() - last < 30_000) {
      schedule()
      return
    }
    if (!enabled() || !claudeBackgroundAllows('ClickUp ledger')) {
      urgent.clear()
      due = false
      return
    }
    running = true
    last = Date.now()
    const full = due
    due = false
    const refs = full ? [] : [...urgent].slice(0, 8)
    for (const ref of refs) {
      urgent.delete(ref)
    }
    // Why «was»: a connection missing from the start is an error; one changed mid-pass is not.
    let wasCurrent = false
    const pass = async (): Promise<void> => {
      const source = reader()
      wasCurrent = source.current()
      const retry = hqReadRetry(() => source.current() && !stopped)
      const deps: HqClickUpLedgerDeps = {
        ...source,
        viewer: retry(source.viewer),
        listMyTasks: retry(source.listMyTasks),
        getTask: retry(source.getTask),
        listComments: retry(source.listComments),
        listReplies: retry(source.listReplies)
      }
      if (!current?.()) {
        state = { lastLookAt: null }
        talked.clear()
      }
      current = deps.current
      if (full) {
        const result = await runHqClickUpLedgerReader(deps, state, talked)
        state = result.state
        if (state.windowAt && !state.tries) {
          due = true
        }
      } else if (refs.length) {
        // An email narrows the look to its tasks. Do not advance the normal cursor or discard unrelated cache entries.
        const watched = new Set(deps.watchedTasks())
        const short = {
          ...deps,
          watchedTasks: () => refs.filter((ref) => watched.has(ref)),
          listMyTasks: async () => []
        }
        await runHqClickUpLedgerReader(short, { lastLookAt: last - 60 * 60_000 })
      }
    }
    try {
      await hqReaderPass(health, pass, () => stopped || (wasCurrent && !current?.()))
    } finally {
      running = false
      if (urgent.size || due) {
        schedule()
      }
    }
  }
  const tick = () => {
    due = true
    void drain()
  }
  const off = onClickUpTaskMail((ref) => {
    urgent.add(ref)
    schedule()
  })
  const first = setTimeout(tick, FIRST_POLL_MS)
  const stopInterval = hqReaderInterval(tick, HQ_CLICKUP_LEDGER_POLL_MS)
  return () => {
    stopped = true
    off()
    clearTimeout(first)
    clearTimeout(timer)
    stopInterval()
  }
}
