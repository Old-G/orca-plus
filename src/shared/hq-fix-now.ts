// Custom build (hq-fix-now-all, hq-fix-now-p1-only): the line «Fix now» leaves under a Codex report — which
// chats work, which have not answered yet, which did not start, which findings a chat already had and how
// many minor ones it left, so it never just says «nothing».
import { HQ_AUTONOMY_REFUSED_NOTE } from './hq-autonomy'
import type { HqRouteAction, HqRouteHandled, HqRouteResult, HqRouteStartFailed } from './hq-routing'

/** The bell's done action of a report «Fix now» took; the rest of it is the chat and the result line. */
const DONE_PREFIX = 'fix-now:'
const DONE_CHAT = /^@(\S+) /

/** `done`: every P0–P2 is with a chat that answered; `starting`: a chat is on its way, nothing went wrong;
 *  `failed`: something did not start or waits on the owner. Only `done` closes the report. */
export type HqFixNowSummary = {
  state: 'done' | 'starting' | 'failed'
  text: string
  /** The chat the card links to. */
  sessionId: string | null
}

export function hqFixNowDoneAction({
  sessionId,
  text
}: Pick<HqFixNowSummary, 'sessionId' | 'text'>): string {
  return `${DONE_PREFIX}${sessionId ? `@${sessionId} ` : ''}${text}`
}

/** What a done action says, when «Fix now» wrote it; lines from before 31.12 name no chat. */
export function hqFixNowDone(
  action: string | null
): Pick<HqFixNowSummary, 'sessionId' | 'text'> | null {
  if (!action?.startsWith(DONE_PREFIX)) {
    return null
  }
  const rest = action.slice(DONE_PREFIX.length)
  const chat = DONE_CHAT.exec(rest)
  return { sessionId: chat?.[1] ?? null, text: chat ? rest.slice(chat[0].length) : rest }
}

const LEVEL = /^\[(P\d)\]/

function handledLabel(item: HqRouteHandled): string {
  const level = LEVEL.exec(item.title)?.[1]
  const by = item.commit ? item.commit.slice(0, 10) : item.address
  return `${item.project}${level ? ` ${level}` : ''}${by ? ` (${by})` : ''}`
}

const names = (list: readonly { project: string }[]): string =>
  [...new Set(list.map((item) => item.project))].join(', ')

const notes = (list: readonly HqRouteAction[]): string =>
  list.map((action) => `${action.project}${action.note ? ` (${action.note})` : ''}`).join(', ')

const chats = (count: number): string => (count === 1 ? 'fixing chat' : `${count} fixing chats`)

function whyNotStarted(item: HqRouteStartFailed): string {
  switch (item.state) {
    case 'unconfirmed':
      return 'autonomy 0, the task is not sent again'
    case 'gave_up':
      return 'no retries left, open it and send the task again'
    case 'returned':
      return 'press Fix now again'
    case 'retried':
      return 'the task was sent again'
    default:
      return 'the router sends the task again'
  }
}

function notStartedParts(list: readonly HqRouteStartFailed[]): string[] {
  return [...new Set(list.map(whyNotStarted))].map((why) => {
    const items = list.filter((item) => whyNotStarted(item) === why)
    return `${chats(items.length)} did not start: ${names(items)} — ${why}`
  })
}

/** Minor findings (P3) never hold the report open — the owner asks for them in a chat (owner 09.12). */
export function hqFixNowSummary(
  result: Pick<
    HqRouteResult,
    'actions' | 'handled' | 'minorLeft' | 'partial' | 'startFailed' | 'working'
  >
): HqFixNowSummary {
  const { actions, handled = [], minorLeft = 0, startFailed = [], working = [] } = result
  const carried = actions.filter((action) => action.kind === 'open' || action.kind === 'continue')
  const opening = carried.filter((action) => action.starting)
  const isLaunched = (action: HqRouteAction): boolean =>
    Boolean(action.sessionId) && !action.note && !action.starting
  // Why the note too: a chat that failed to stand in for today's keeps that chat's id beside the reason.
  const failed = carried.filter((action) => !action.starting && !isLaunched(action))
  const unanswered = startFailed.filter((item) => item.state === 'unconfirmed' && !item.failed)
  const notStarted = startFailed.filter((item) => !unanswered.includes(item))
  const known = new Set([...working, ...startFailed].map((item) => item.sessionId))
  const pending = [
    ...unanswered,
    // Why: a host older than `working` never looked, so the chat is opened and no more is known.
    ...carried.filter((action) => isLaunched(action) && !known.has(action.sessionId ?? ''))
  ]
  const suggested = actions.filter((action) => action.kind === 'suggest')
  const waiting = actions.filter((action) => action.kind === 'wait')
  const withChat = handled.find((item) => item.sessionId)
  const onlyHandled =
    handled.length > 0 && actions.length + startFailed.length + working.length === 0
  const minor = `minor left: ${minorLeft} (fixed only on your request)`
  const parts = [
    working.length > 0
      ? `${chats(working.length)} ${working.length === 1 ? 'is' : 'are'} working: ${names(working)}`
      : null,
    pending.length > 0
      ? `${chats(pending.length)} opened, no answer from ${pending.length === 1 ? 'it' : 'them'} yet: ${names(pending)}`
      : null,
    opening.length > 0
      ? `${chats(opening.length)} ${opening.length === 1 ? 'is' : 'are'} still opening: ${names(opening)}`
      : null,
    suggested.length > 0 ? `asks you first: ${notes(suggested)}` : null,
    waiting.length > 0 ? `waits: ${notes(waiting)}` : null,
    failed.length > 0 ? `did not start: ${notes(failed)} — press Fix now again` : null,
    ...notStartedParts(notStarted),
    handled.length > 0
      ? `${onlyHandled ? (withChat ? 'the fixing chat already has them —' : 'All P0–P2 findings already handled —') : 'already handled:'} ${handled.map(handledLabel).join(', ')}`
      : null
  ].filter((part): part is string => part !== null)
  const empty = parts.length === 0
  if (minorLeft > 0) {
    parts.push(
      empty
        ? `No P0–P2 — ${minorLeft === 1 ? '1 minor finding' : `${minorLeft} minor findings`} left, fixed only on your request`
        : minor
    )
  }
  if (result.partial) {
    // Why (Codex 09.12): a read cut at the journal's limit may have missed P0–P2 rows, so the report stays open.
    parts.push('the journal read was cut — press Fix now again')
  }
  const text = parts.join(' · ') || 'This report has no findings in the journal.'
  // Why `refused` (r2): a busy project's note replaces the refusal's; an older host sends only the note.
  const refused = suggested.some(
    (action) => action.refused ?? action.note === HQ_AUTONOMY_REFUSED_NOTE
  )
  const wrong =
    parts.length === 0 || failed.length + notStarted.length + waiting.length > 0 || refused
  const unsettled = pending.length + opening.length > 0 || result.partial === true
  return {
    state: wrong ? 'failed' : unsettled ? 'starting' : 'done',
    sessionId:
      [...working, ...pending].find((item) => item.sessionId)?.sessionId ??
      withChat?.sessionId ??
      null,
    text: text.charAt(0).toUpperCase() + text.slice(1)
  }
}
