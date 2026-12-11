// Custom build (hq-fix-now-all, hq-fix-now-p1-only): the line «Fix now» leaves under a Codex report — which
// chats it opened, which projects wait, which findings a chat already had and how many minor ones it left,
// so it never just says «nothing».
import { HQ_AUTONOMY_REFUSED_NOTE } from './hq-autonomy'
import type { HqRouteHandled, HqRouteResult } from './hq-routing'

/** The bell's done action of a report «Fix now» took; the rest of it is the result line. */
export const HQ_FIX_NOW_DONE_PREFIX = 'fix-now:'

const LEVEL = /^\[(P\d)\]/

function handledLabel(item: HqRouteHandled): string {
  const level = LEVEL.exec(item.title)?.[1]
  const by = item.commit ? item.commit.slice(0, 10) : item.address
  return `${item.project}${level ? ` ${level}` : ''}${by ? ` (${by})` : ''}`
}

function chats(count: number): string {
  return count === 1 ? '1 fixing chat' : `${count} fixing chats`
}

function minor(count: number): string {
  return `minor left: ${count} (fixed only on your request)`
}

/**
 * `ok`: some chat took findings; `complete`: no P0/P1 is left waiting or failed to start. Minor findings
 * (P2/P3) never hold the report open — the owner asks for them in a chat (owner 09.12).
 */
export function hqFixNowSummary(
  result: Pick<HqRouteResult, 'actions' | 'handled' | 'minorLeft' | 'partial' | 'startFailed'>
): FixNowSummary {
  const summary = summarize(result)
  // Why (Codex 12.12): a fixing chat that never started still holds its P0/P1 findings — the report stays open.
  const unstarted = result.startFailed ?? []
  if (unstarted.length > 0) {
    const resent = unstarted.filter((item) => item.state === 'retried').length
    const unconfirmed = unstarted.filter((item) => item.state === 'unconfirmed').length
    const waiting = unstarted.filter(
      (item) => item.state === 'waiting' || item.state === 'due'
    ).length
    const note = [
      resent > 0 ? `${resent} fixing chat(s) did not start — the task was sent again` : null,
      unconfirmed > 0
        ? `${unconfirmed} fixing chat(s) have not shown a start yet — press Fix now again`
        : null,
      waiting > 0
        ? `${waiting} fixing chat(s) did not start — the router sends the task again`
        : null
    ]
      .filter((part): part is string => part !== null)
      .join(' · ')
    const base =
      result.actions.length === 0 && (result.handled ?? []).length === 0 ? '' : `${summary.text} · `
    return { ...summary, complete: false, text: `${base}${note}` }
  }
  // Why (Codex 09.12): a read cut at the journal's limit may have missed P0/P1 rows, so the report stays open.
  return result.partial === true
    ? {
        ...summary,
        complete: false,
        text: `${summary.text} · the journal read was cut — press Fix now again`
      }
    : summary
}

type FixNowSummary = { ok: boolean; complete: boolean; text: string }

function summarize(
  result: Pick<HqRouteResult, 'actions' | 'handled' | 'minorLeft'>
): FixNowSummary {
  const handled = result.handled ?? []
  const minorLeft = result.minorLeft ?? 0
  const opened = result.actions.filter((action) => action.kind === 'open' && action.sessionId)
  const failed = result.actions.filter((action) => action.kind === 'open' && !action.sessionId)
  const continued = result.actions.filter((action) => action.kind === 'continue')
  const suggested = result.actions.filter((action) => action.kind === 'suggest')
  const waiting = result.actions.filter((action) => action.kind === 'wait')
  const names = (list: typeof result.actions): string =>
    list.map((action) => action.project).join(', ')
  const notes = (list: typeof result.actions): string =>
    list.map((action) => `${action.project}${action.note ? ` (${action.note})` : ''}`).join(', ')
  if (result.actions.length === 0) {
    if (handled.length > 0) {
      const taken = `All P0/P1 findings already handled — ${handled.map(handledLabel).join(', ')}`
      return {
        ok: true,
        complete: true,
        text: minorLeft > 0 ? `${taken} · ${minor(minorLeft)}` : taken
      }
    }
    return minorLeft > 0
      ? {
          ok: true,
          complete: true,
          text: `No P0/P1 — ${minorLeft === 1 ? '1 minor finding' : `${minorLeft} minor findings`} left, fixed only on your request`
        }
      : { ok: false, complete: false, text: 'This report has no findings in the journal.' }
  }
  const parts = [
    opened.length > 0
      ? `Opened ${chats(opened.length)}: ${names(opened)} (start not confirmed yet — press Fix now again)`
      : null,
    continued.length > 0
      ? `handed to today’s chat: ${names(continued)} (start not confirmed yet — press Fix now again)`
      : null,
    suggested.length > 0 ? `asks you first: ${notes(suggested)}` : null,
    waiting.length > 0 ? `waits: ${notes(waiting)}` : null,
    failed.length > 0 ? `did not start: ${notes(failed)}` : null,
    handled.length > 0 ? `already handled: ${handled.map(handledLabel).join(', ')}` : null,
    minorLeft > 0 ? minor(minorLeft) : null
  ].filter((part): part is string => part !== null)
  const text = parts.join(' · ')
  return {
    ok: opened.length + continued.length + suggested.length > 0,
    // Why (Codex 12.12): a chat opened just now has not shown its start yet; the next «Fix now» confirms it.
    // Why (Codex 05.12, round 17): a refused autonomy.yaml is fixed and retried, so the report stays open.
    complete:
      opened.length === 0 &&
      // Why (Codex 12.12): a chat handed more findings may still be starting — the next click confirms it.
      continued.length === 0 &&
      waiting.length === 0 &&
      failed.length === 0 &&
      // Why `refused` (r2): a busy project's note replaces the refusal's.
      // and an older host sends no `refused`, only the note (paired clients).
      !suggested.some((action) => action.refused ?? action.note === HQ_AUTONOMY_REFUSED_NOTE),
    text: text.charAt(0).toUpperCase() + text.slice(1)
  }
}
