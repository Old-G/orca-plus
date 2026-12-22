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
  /** Into the other chat's own queue, where they run next; what could not move stays. */
  move: (from: string, to: string, ids: ReadonlySet<string>) => Promise<void>
  withdraw: (sessionId: string, ids: readonly string[]) => Promise<void>
}

/** What Orca+ tells a chat about itself: once the chat is finished it is no one's news. */
const STALE_NOTICE =
  /^Orca\+ (?:· (?:your Lead changed|you have a Lead now|you are no longer the Lead)|перезапущена на `[^`]*` \(выкатка\))/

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

/** `held`: why the chat stays open for its queue; null once nothing undelivered is left. `moved`: handing on
 *  took time, so what the caller checked before it is old. */
export async function passOnUndelivered(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  from: string,
  successor: string | null
): Promise<{ held: string | null; moved: boolean }> {
  const queue = deps.chatQueue
  if (!queue) {
    return { held: null, moved: false }
  }
  const waiting = async (): Promise<HqUndelivered[]> =>
    (await queue.undelivered(from)).filter((message) => !STALE_NOTICE.test(message.text))
  try {
    const messages = await waiting()
    if (messages.length === 0) {
      return { held: null, moved: false }
    }
    const count = `undelivered: ${messages.length} in its queue`
    const ids = messages.map((message) => message.id)
    if (successor) {
      await queue.move(from, successor, new Set(ids))
    } else if (messages.some((message) => !message.relayable)) {
      return {
        held: `${count}, one typed in it or with a file, and no chat continues it`,
        moved: false
      }
    } else {
      const lead = (await deps.openLeadOf?.(from)) ?? null
      if (!lead) {
        return { held: `${count}, and no open chat continues or leads it`, moved: false }
      }
      // Why remembered: a letter sent before a withdraw that failed must not go again every sweep.
      const untold = messages.filter((message) => !journal.passedOn.has(message.id))
      if (untold.length > 0) {
        // Why from the chat itself: the dispatcher's own sends read as the owner's («HQ+») and skip the batch.
        await deps.send({ sessionId: from }, { address: lead, text: letterOf(untold) })
        untold.forEach((message) => journal.passedOn.add(message.id))
      }
      await queue.withdraw(from, ids)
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

/** Closes a chat `to` took over: what `from` never got goes there first. False: it stays open. */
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
  // Why again: a message that came while the tab closed waits in a chat nobody will open.
  const late = await passOnUndelivered(deps, journal, from, to)
  if (late.held) {
    deps.log(`${from} closed with ${late.held}`)
  }
  return true
}
