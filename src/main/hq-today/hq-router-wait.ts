// Custom build (hq-router): a read the router waits on for a bounded time, and the DM context read
// (DM burst, owner 18.12) — kept apart from hq-router.ts for its size.
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const HQ_ROUTER_DM_CONTEXT_TIMEOUT_MS = 4_000

/** The run's result, or null when it throws or takes longer than `ms` (the run is aborted then). */
export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number
): Promise<T | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, ms)
  })
  try {
    return await Promise.race([run(controller.signal).catch(() => null), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Whether a «Name: text» context line is one the draft's own text already holds (the burst itself). */
function hqRouterLineInText(line: string, text: string): boolean {
  const body = line.slice(line.indexOf(': ') + 2).trim()
  return body.length > 0 && text.includes(body)
}

/** The author's DM before this draft, minus the draft's own lines; undefined outside a DM or with no reader. */
export async function hqRouterDmLines(
  draft: HqIntakeDraft,
  dmContext: ((channel: string, now: number) => Promise<string[] | null>) | undefined,
  now: number,
  timeoutMs: number | undefined
): Promise<string[] | undefined> {
  // Why (Codex R1): a G-id may be a private channel, not a group DM — only a one-to-one DM is read.
  if (draft.venue !== 'dm' || !dmContext) {
    return undefined
  }
  const lines = await withTimeout(
    () => dmContext(draft.channel, now),
    timeoutMs ?? HQ_ROUTER_DM_CONTEXT_TIMEOUT_MS
  )
  return (lines ?? []).filter((line) => !hqRouterLineInText(line, draft.text))
}
