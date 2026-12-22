// Custom build (hq-close-keeps-messages, T2c 22.12): a chat closes only with nothing undelivered in its queue.
// What it never got goes to the chat that continues its work, else in one letter to its Lead; what neither can
// take keeps it open. Why anything waits in a finished chat: a restart or a failed turn pauses its queue.
import type { HqLiveSession } from '../../shared/hq-sessions'
import { hqSameThread } from './hq-same-thread'
import type { HqSessionJournal, HqSessionsDeps } from './hq-session-journal'

/** A message waiting in a chat's queue that no turn took. */
export type HqUndelivered = {
  id: string
  text: string
  /** Another chat's words and nothing else, so its text can go on in a letter; the rest only a queue can take. */
  relayable: boolean
}

export type HqChatQueue = {
  /** In queue order; throws when the queue cannot be read. */
  undelivered: (sessionId: string) => Promise<HqUndelivered[]>
  /** Into the other chat's own queue, where they run next (one whose send had failed waits there for Send);
   *  what could not move stays. */
  move: (from: string, to: string, ids: ReadonlySet<string>) => Promise<void>
  /** Only those that still say what was read. */
  withdraw: (sessionId: string, messages: readonly HqUndelivered[]) => Promise<void>
}

/** What Orca+ tells a chat about itself: once the chat is finished it is no one's news. */
const STALE_NOTICE =
  /^Orca\+ (?:· (?:your Lead changed|you have a Lead now|you are no longer the Lead)|перезапущена на `[^`]*` \(выкатка\))/

/** Why relayable: a notice the owner wrote his own words into is his message. */
const isNotice = ({ relayable, text }: HqUndelivered): boolean =>
  relayable && STALE_NOTICE.test(text)

/** The open chat that goes on with this one's work: its handoff's, or one it launched on its own thread. */
export function hqContinuedBy(
  deps: HqSessionsDeps,
  chat: HqLiveSession,
  live: readonly HqLiveSession[]
): string | null {
  const next = live.find(
    (other) =>
      other.sessionId !== chat.sessionId &&
      other.tabOpen &&
      other.state !== 'closed' &&
      (other.sessionId === chat.handedOffTo ||
        (deps.launchOf?.(other.sessionId)?.by === chat.sessionId && hqSameThread(chat, other)))
  )
  return next?.sessionId ?? null
}

function letterOf(messages: readonly HqUndelivered[]): string {
  const count = messages.length === 1 ? 'A message' : `${messages.length} messages`
  return [
    `Orca+ · this chat finished and closes. ${count} in its queue never reached it; send on what still matters:`,
    ...messages.map((message) => message.text)
  ].join('\n\n')
}

/** Why with its words: an edit makes the message news again. */
const asSent = ({ id, text }: HqUndelivered): string => `${id}\n${text}`

type HqPassedOn = { held: string | null; moved: boolean }

/** `held`: why the chat stays open for its queue; null once nothing undelivered is left. `moved`: handing on
 *  took time, so what the caller checked before it is old. */
export function passOnUndelivered(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  from: string,
  successor: string | null
): Promise<HqPassedOn> {
  // Why one at a time for a chat: a handoff must not move what the sweep's letter is just carrying.
  const before = journal.passing.get(from) ?? Promise.resolve()
  const passed = before.then(() => passOn(deps, journal, from, successor))
  journal.passing.set(from, passed)
  return passed.finally(() => {
    if (journal.passing.get(from) === passed) {
      journal.passing.delete(from)
    }
  })
}

async function passOn(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  from: string,
  successor: string | null
): Promise<HqPassedOn> {
  const queue = deps.chatQueue
  if (!queue) {
    return { held: null, moved: false }
  }
  const waiting = async (): Promise<HqUndelivered[]> =>
    (await queue.undelivered(from)).filter((message) => !isNotice(message))
  try {
    if ((await waiting()).length === 0) {
      return { held: null, moved: false }
    }
    const lead = successor ? null : ((await deps.openLeadOf?.(from)) ?? null)
    // Why read again: finding the Lead takes time; a turn or an edit may have changed the queue meanwhile.
    const messages = await waiting()
    if (messages.length === 0) {
      return { held: null, moved: true }
    }
    const count = `undelivered: ${messages.length} in its queue`
    if (successor) {
      // Why looked at again: the caller's list may be minutes old, and a closed chat would take them to History.
      // Why its turn as well: a chat a handoff just started works before its tab is listed.
      const next = (await deps.live()).find((chat) => chat.sessionId === successor)
      if (!next || !(next.midTurn || (next.tabOpen && next.state !== 'closed'))) {
        return {
          held: `${count}, and ${successor}, which goes on with it, is closed`,
          moved: false
        }
      }
      await queue.move(from, successor, new Set(messages.map((message) => message.id)))
    } else if (messages.some((message) => !message.relayable)) {
      return {
        held: `${count}, one typed in it or with a file, and no chat continues it`,
        moved: false
      }
    } else if (!lead) {
      return { held: `${count}, and no open chat continues or leads it`, moved: false }
    } else {
      // Why remembered: a letter sent before a withdraw that failed must not go again every sweep.
      const untold = messages.filter((message) => !journal.passedOn.has(asSent(message)))
      if (untold.length > 0) {
        // Why from the chat itself: the dispatcher's own sends read as the owner's («HQ+») and skip the batch.
        await deps.send({ sessionId: from }, { address: lead, text: letterOf(untold) })
        untold.forEach((message) => journal.passedOn.add(asSent(message)))
      }
      await queue.withdraw(from, messages)
    }
    const left = await waiting()
    return left.length > 0
      ? { held: `undelivered: ${left.length} in its queue could not be handed on`, moved: true }
      : { held: null, moved: true }
  } catch (error) {
    return {
      held: `undelivered: its queue was not read or handed on: ${error instanceof Error ? error.message : String(error)}`,
      moved: false
    }
  }
}

/** Once more, after the tab closed: a message that came meanwhile waits in a chat nobody will open. When nobody
 *  can take it, the chat comes back with it; returns why, null once nothing waits. */
export async function passOnLate(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  from: string,
  successor: string | null
): Promise<string | null> {
  const late = await passOnUndelivered(deps, journal, from, successor)
  if (!late.held) {
    await dropNotices(deps, from)
    return null
  }
  await deps.reopenChat?.(from).catch((error: unknown) => {
    deps.log(`${from} did not come back: ${String(error)}`)
  })
  return late.held
}

/** Why: left waiting, a notice keeps the closed chat open in the host, and its merged worktree with it. */
async function dropNotices(deps: HqSessionsDeps, from: string): Promise<void> {
  try {
    const notices = ((await deps.chatQueue?.undelivered(from)) ?? []).filter(isNotice)
    if (notices.length > 0) {
      await deps.chatQueue?.withdraw(from, notices)
    }
  } catch (error) {
    deps.log(`${from}: its notices still wait in it: ${String(error)}`)
  }
}

/** Closes a chat `to` took over: what `from` never got goes there first. False: it stays open, or is back. */
export async function closeTakenOver(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  from: string,
  to: string,
  close: () => Promise<boolean>
): Promise<boolean> {
  const passed = await passOnUndelivered(deps, journal, from, to)
  if (passed.held) {
    deps.log(`${from} stays open though ${to} took it over: ${passed.held}`)
    return false
  }
  if (!(await close())) {
    return false
  }
  const late = await passOnLate(deps, journal, from, to)
  if (late) {
    deps.log(`${from} is back though ${to} took it over: ${late}`)
  }
  return !late
}
