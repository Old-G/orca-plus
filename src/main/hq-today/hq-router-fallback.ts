// Router v3 T4 (owner 03.12): the poll's step for a 👾 with no live chat — the router found none (`new`),
// or the chat it named is gone. The card gets the no-chat pick (a new chat in the project, else the HQ
// dispatcher); with `hqRouterNoChatAuto` on (off by default since T11, owner 04.12), a 👾 card new this
// poll starts it by itself while Claude's free limit is above the floor, once — the router's own record
// of sends (router_sends) keeps a later poll from starting another.
import {
  hqRouterDispatcherPrompt,
  hqRouterNoChatChoice,
  hqRouterNoChatMayStart
} from '../../shared/hq-router-fallback'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { HQ_ROUTER_SEND_FIRST_HOWS } from './hq-router-auto-gate'
import { hqRouterLogKey } from './hq-intake-close-route'

export type HqRouterNoChatDeps = {
  /** The setting: off = the card offers both and waits. */
  autoOn: () => boolean
  /** The HQ repo: never «the project» of a message. */
  hqRepoId: () => string | null
  /** True when the chat's session no longer exists — nothing can bring it back. */
  gone: (chat: string) => boolean
  /** Claude's free limit now, percent; null when unknown (then nothing starts by itself). */
  freePercent: () => number | null
  minFree: () => number
  /** A new chat in the repo's workspace (HQ's own for null) that took `prompt`; null when it did not start. */
  start: (
    repoId: string | null,
    prompt: string,
    card: HqIntake
  ) => Promise<{ sessionId: string; title: string } | null>
  /** The router's record of sends for this message (router_sends), oldest first. */
  sends: (key: string) => readonly { chat: string; at: number; refusedAt: number | null }[]
  recordSend: (key: string, chat: string, at: number) => void
  /** Marks the message's open log row as the router's own, so its outcome can be written. */
  markAuto: (key: string) => void
  rewriteOutcome: (
    key: string,
    input: { chosen: string; at: number; reason: string; by: 'router' }
  ) => void
  now: () => number
}

/** The card with its no-chat pick when it has no live chat; the same card otherwise or once placed. */
export function withNoChat(
  card: HqIntake,
  deps: Pick<HqRouterNoChatDeps, 'gone' | 'hqRepoId'>
): HqIntake {
  const route = card.route
  if (!route || route.how === 'new-mark' || card.noChat) {
    return card
  }
  if (route.target !== 'new' && !deps.gone(route.target)) {
    return card
  }
  // Why (T11, Codex): a guessed chat that is gone is no hint of the project — the card's own project
  // (the channel's in HQ's slack-channels.yaml) decides; a strong signal's gone chat still counts.
  const guessed = !HQ_ROUTER_SEND_FIRST_HOWS.has(route.how) && card.repoId !== null
  const noChat = hqRouterNoChatChoice(
    [
      ...(guessed ? [] : [{ repoId: route.repoId, project: route.project }]),
      { repoId: card.repoId, project: card.project }
    ],
    deps.hqRepoId()
  )
  return { ...card, noChat, route: { ...route, target: 'new', level: 'new' } }
}

/** A 👾 the router placed by a signal or a model — not a 🆕, a «no model answered», a paste or a mention. */
function mayStartItself(card: HqIntake): boolean {
  const how = card.route?.how
  return !card.pasted && card.via !== 'mention' && how !== 'new-mark' && how !== 'fallback'
}

/** Starts the card's no-chat pick; the card as sent, or null when it did not start. */
export async function startNoChat(
  card: HqIntake,
  deps: HqRouterNoChatDeps
): Promise<HqIntake | null> {
  const noChat = card.noChat
  if (!card.route || !noChat) {
    return null
  }
  const forward = hqIntakePrompt(card, {
    projectName: noChat.project?.name ?? null,
    note: ''
  })
  const prompt = noChat.pick === 'hq' ? hqRouterDispatcherPrompt(forward) : forward
  const at = deps.now()
  const started = await deps
    .start(noChat.pick === 'project' ? (noChat.project?.repoId ?? null) : null, prompt, card)
    .catch(() => null)
  if (!started) {
    return null
  }
  const key = hqRouterLogKey(card)
  deps.recordSend(key, started.sessionId, at)
  deps.markAuto(key)
  deps.rewriteOutcome(key, {
    chosen: started.sessionId,
    at,
    reason: `no-chat-${noChat.pick}`,
    by: 'router'
  })
  return { ...card, sent: { chat: started.sessionId, title: started.title, at } }
}

/**
 * The poll's part, after send-first: every open card not sent yet gets its no-chat pick when it has no
 * live chat; a 👾 card new this poll (not raised before) starts it by itself when the limit has room.
 */
export async function applyNoChat(
  cards: Map<string, HqIntake>,
  raised: ReadonlyMap<string, unknown>,
  upgraded: Set<string>,
  deps: HqRouterNoChatDeps | undefined,
  noteMark?: (key: string, outcome: string) => void,
  handled: ReadonlySet<string> = new Set(),
  /** Router v3 T1: the 🤖 on the message once the new chat took it. */
  taken?: (card: HqIntake, on: boolean) => void
): Promise<void> {
  if (!deps) {
    return
  }
  for (const [key, card] of cards) {
    if (handled.has(key) || !card.route || card.sent || card.notMine?.length) {
      continue
    }
    const placed = withNoChat(card, deps)
    // Why: a poll that started the chat but crashed before saving the card — the record has the send.
    const earlier = deps.sends(hqRouterLogKey(card)).findLast((send) => send.refusedAt === null)
    if (earlier && placed.noChat) {
      cards.set(key, { ...placed, sent: { chat: earlier.chat, title: null, at: earlier.at } })
      if (raised.has(key)) {
        upgraded.add(key)
      }
      continue
    }
    let next = placed
    if (
      placed.noChat &&
      !raised.has(key) &&
      mayStartItself(placed) &&
      deps.autoOn() &&
      hqRouterNoChatMayStart(deps.freePercent(), deps.minFree())
    ) {
      next = (await startNoChat(placed, deps)) ?? placed
      if (next.sent) {
        taken?.(next, true)
      }
      noteMark?.(
        key,
        next.sent
          ? `no chat → started ${placed.noChat.pick} ${next.sent.chat}`
          : 'no chat → start failed, the card asks'
      )
    }
    if (next !== card) {
      cards.set(key, next)
      if (raised.has(key)) {
        upgraded.add(key)
      }
    }
  }
}

let provided: HqRouterNoChatDeps | undefined

/** Set once Orca+ has its stores and rate limits (the bell's registration); until then the step is off. */
export function provideHqRouterNoChat(deps: HqRouterNoChatDeps | undefined): void {
  provided = deps
}

export function hqRouterNoChatNow(): HqRouterNoChatDeps | undefined {
  return provided
}
