// Custom build (chat-send-live, A2 28.11): `orca chat send` hands a message to a chat that is open, not
// to whichever chat last held the address. A closed chat is brought back only on --revive, and an address
// with two open chats takes a session id instead — a guess sent a «stop» and reports to the wrong chat
// and woke closed ones into duplicate workers (U1 audit, rakes support-lead).
import { HQ_JOURNAL_KIND, type HqSession } from '../../shared/hq-journal'
import type { HqCallerScope } from './hq-journal-rooms'
import type { HqThreads } from './hq-journal-threads'
import { HQ_SEND_TO_LEAD, type HqLeadResult } from '../../shared/hq-lead-of'
import type { HqLeadOfAsk } from './hq-lead-of'
import type { HqThreadsDeps } from './hq-journal-threads'

/** What `orca chat send` does with a closed chat: `revive` brings it back (HQ+, the phone, the
 *  dispatcher); `refuse` says so and sends nothing (the CLI without --revive). */
export type HqSendOnClosed = 'revive' | 'refuse'

export type HqSendLiveDeps = {
  getSession: (sessionId: string) => HqSession | null
  liveSessionOf?: (sessionId: string) => string
  /** The chats with a tab open; null when they could not be read (then nothing is refused). */
  openTabs?: () => ReadonlySet<string> | null
}

export const HQ_JOURNAL_OFF = 'The HQ+ journal is off (Settings → Workspace → HQ+ journal).'

export function deliverySession(
  pulse: Pick<HqThreadsDeps['pulse'], 'deliverySession' | 'liveSessionOf'>,
  id: string
): string {
  const session = pulse.deliverySession
    ? pulse.deliverySession(id)
    : (pulse.liveSessionOf?.(id) ?? id)
  if (!session) {
    throw new Error('This chat has no unique continuation in its room. Select the exact session.')
  }
  return session
}

const LIST_MAX = 5

function short(sessionId: string): string {
  return sessionId.slice(0, 8)
}

/** The chats on `address`, each followed to the chat that continues it, newest first, once each. */
function chainEnds(deps: HqSendLiveDeps, sessions: readonly HqSession[]): string[] {
  return [...new Set(sessions.map((s) => deps.liveSessionOf?.(s.sessionId) ?? s.sessionId))]
}

/** The open chats of a project, as `address (sessionId)`, for the hint of a refused send. */
function openOfProject(
  deps: HqSendLiveDeps,
  open: ReadonlySet<string>,
  project: string | null
): string[] {
  if (!project) {
    return []
  }
  return [...open]
    .map((sessionId) => deps.getSession(sessionId))
    .filter((session): session is HqSession => session?.project === project)
    .slice(0, LIST_MAX)
    .map((session) => `${session.address ?? '(no address)'} (${session.sessionId})`)
}

/**
 * A revive may bring back one known thread. It cannot resolve competing addresses.
 */
export function hqPickOnAddress(
  deps: HqSendLiveDeps,
  address: string,
  sessions: readonly HqSession[]
): HqSession | null {
  const open = deps.openTabs?.() ?? null
  if (!sessions.length) {
    return null
  }
  const ends = chainEnds(deps, sessions)
  const live = ends.filter((sessionId) => open?.has(sessionId))
  if (live.length === 1) {
    return deps.getSession(live[0]) ?? sessions.find((s) => s.sessionId === live[0]) ?? null
  }
  if (live.length > 1) {
    throw new Error(
      `${live.length} chats are open on ${address}: ${live
        .slice(0, LIST_MAX)
        .map((sessionId) => {
          const state = deps.getSession(sessionId)?.state
          return state ? `${sessionId} (${state})` : sessionId
        })
        .join(', ')}. Not sent: send to one by its sessionId (\`orca chat send <sessionId> "…"\`).`
    )
  }
  if (ends.length > 1) {
    const parents = new Set(sessions.map((s) => s.parentSessionId))
    const last = ends.filter((id) => !parents.has(id))
    if (last.length !== 1) {
      throw new Error('Several chats share this address. Select the exact session.')
    }
    return deps.getSession(last[0]) ?? null
  }
  return sessions[0]
}

/** Throws when `onClosed` is `refuse` and the chat that would take the message is closed. */
export function hqRefuseClosed(
  deps: HqSendLiveDeps,
  target: { sessionId: string; project: string | null },
  shown: string,
  onClosed: HqSendOnClosed,
  notDelivered: (message: string) => Error
): void {
  const open = deps.openTabs?.() ?? null
  if (onClosed !== 'refuse' || !open || open.has(target.sessionId)) {
    return
  }
  const others = openOfProject(deps, open, target.project)
  throw notDelivered(
    [
      `The chat on ${shown} (${short(target.sessionId)}) is closed. Not sent.`,
      others.length > 0
        ? `Open chats of ${target.project}: ${others.join(', ')}.`
        : `No chat of ${target.project ?? 'that project'} is open.`,
      `Bring it back with \`orca chat send ${shown} --revive "…"\`, or start a new chat from its brief (\`orca agent launch\`).`
    ].join(' ')
  )
}

/** Custom build (hq-lead-of, A1): `lead` is the Lead of the sender's plan; any other address as given. */
export async function hqSendAddress(
  asked: string,
  sessionId: string | null,
  leadOf: ((ask: HqLeadOfAsk) => Promise<HqLeadResult>) | undefined
): Promise<string> {
  if (asked.toLowerCase() !== HQ_SEND_TO_LEAD) {
    return asked
  }
  if (!leadOf) {
    throw new Error('Finding the Lead is not available on this host; send to its sessionId.')
  }
  return (await leadOf({ sessionId })).sessionId
}

/** Why a chat did not take the message, when Orca+ tried it. */
export function hqNotTakenText(address: string, onClosed: HqSendOnClosed): string {
  return onClosed === 'refuse'
    ? `The chat on ${address} did not take the message: it is closed or still starting. Not sent. Send again in a moment; a closed one comes back with \`orca chat send ${address} --revive "…"\`, or start a new chat from its brief.`
    : `The chat on ${address} is closed and Orca+ could not bring it back; open it from History and send again.`
}

/** Custom build (hq-cold-handoff, L3): the new chat that took the message for a cold chat; null delivers
 *  it as before (switch off, a warm chat, a failed start). */
export async function hqColdChat(
  deps: Pick<HqThreadsDeps, 'coldHandoff'>,
  sessionId: string,
  work: string,
  from: string | null,
  deliver?: (sessionId: string, prompt: string) => Promise<boolean>
): Promise<string | null> {
  return (await deps.coldHandoff?.({ sessionId, work, from, deliver }).catch(() => null)) ?? null
}

/** «28.11 19:47»: when a quoted entry was written. */
export function hqSendStamp(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// Why: a reopened chat takes a moment to attach its session before it can take a turn.
const REOPEN_TRIES = 15
const REOPEN_STEP_MS = 1_000

export type HqDeliverDeps = Pick<HqThreadsDeps, 'deliver' | 'reopen' | 'wait' | 'sessionWorkspace'>

/** Hands the chat a prompt, bringing it back once when it is closed (unless `revive` is false). */
export async function deliverOrReopen(
  deps: HqDeliverDeps,
  target: { sessionId: string; worktreeId: string | null },
  prompt: string,
  revive = true,
  validate?: () => void,
  operationId?: string
): Promise<{ taken: boolean; reopened: boolean; worktreeId: string | null }> {
  let reopened = false
  validate?.()
  let taken = await deps.deliver(target.sessionId, prompt, validate, operationId)
  const worktreeId = target.worktreeId ?? deps.sessionWorkspace(target.sessionId)
  if (!taken) {
    validate?.()
  }
  if (!taken && revive && worktreeId && deps.reopen(target.sessionId, worktreeId)) {
    reopened = true
    for (let tries = 0; tries < REOPEN_TRIES && !taken; tries += 1) {
      await deps.wait(REOPEN_STEP_MS)
      validate?.()
      taken = await deps.deliver(target.sessionId, prompt, validate, operationId)
    }
  }
  return { taken, reopened, worktreeId }
}

type SendMessage = Parameters<HqThreads['send']>[1]
type DeliverMessage = (
  scope: HqCallerScope,
  message: SendMessage,
  validate?: () => void,
  /** Given the promise of a phone's answer still on its way to the chat. */
  settling?: (arrival: Promise<void>) => void
) => ReturnType<HqThreads['send']>

// Pin a Board answer to the question, including across a restore or an overlapping phone tap.
export function guardOwnerReplies(deps: HqThreadsDeps, send: DeliverMessage): HqThreads['send'] {
  const pending = new Set<string>()
  return async (caller, message) => {
    if (!deps.enabled()) {
      throw new Error(HQ_JOURNAL_OFF)
    }
    const scope = await deps.scope(caller)
    const entry = message.replyTo ? deps.pulse.getEntry(message.replyTo) : null
    if (
      scope.kind !== 'overview' ||
      scope.sessionId ||
      entry?.kind !== HQ_JOURNAL_KIND.chatReport ||
      !entry.sessionId ||
      !entry.needs.startsWith('owner:')
    ) {
      return send(scope, message)
    }
    const id = entry.sessionId
    if (pending.has(entry.id)) {
      throw new Error('This question is already being answered.')
    }
    if (message.address.trim() !== entry.address && message.address.trim() !== id) {
      throw new Error('The reply does not match the selected question.')
    }
    const location = deps.sessionLocation?.(id)
    const workspace = deps.pulse.getSession(id)?.worktreeId ?? deps.sessionWorkspace(id)
    const validate = () => {
      const now = deps.pulse.getEntry(entry.id)
      const session = deps.pulse.getSession(id)
      const native = deps.sessionWorkspace(id)
      if (
        !deps.enabled() ||
        (location && deps.sessionLocation?.(id) !== location) ||
        (native && native !== workspace) ||
        (session?.worktreeId ?? native) !== workspace ||
        !now ||
        now.status !== 'open' ||
        now.sessionId !== id ||
        now.workspace !== entry.workspace ||
        now.address !== entry.address ||
        now.at !== entry.at ||
        now.title !== entry.title ||
        now.body !== entry.body ||
        now.needs !== entry.needs ||
        !session ||
        session.workspace !== entry.workspace ||
        session.address !== entry.address ||
        deliverySession(deps.pulse, id) !== id
      ) {
        throw new Error('The question or its chat changed. Refresh the card before answering.')
      }
    }
    validate()
    pending.add(entry.id)
    let arrival: Promise<void> | undefined
    try {
      return await send(scope, { ...message, address: id }, validate, (coming) => {
        arrival = coming
      })
    } finally {
      const release = (): void => void pending.delete(entry.id)
      if (arrival) {
        void arrival.finally(release)
      } else {
        release()
      }
    }
  }
}
