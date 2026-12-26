// Where the owner's own send of an intake card stands, so a repeat never becomes a second copy.
import { hqIntakeContent } from '../../shared/hq-intake-content'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { HQ_SPLIT_TURN } from '../orca-plus/pulse/pulse-intake-turns'
import { canLaunchIntake, intakeTurn, type runIntakeTurn } from './hq-intake-turn'

type Taken = { content: string; chat: string; at: number }

const KEPT_MS = 15 * 60_000

export function ownerDeliveries() {
  // Why: the turn's record goes once a chat takes it, while the card stays open until the window closes it.
  const taken = new Map<string, Taken>()
  return {
    note(id: string, card: HqIntake, chat: string): void {
      const at = Date.now()
      for (const [other, entry] of taken) {
        if (at - entry.at >= KEPT_MS) {
          taken.delete(other)
        }
      }
      taken.set(id, { content: hqIntakeContent(card), chat, at })
    },
    takenBy(id: string, card: HqIntake): string | null {
      const entry = taken.get(id)
      return entry && entry.content === hqIntakeContent(card) && Date.now() - entry.at < KEPT_MS
        ? entry.chat
        : null
    },
    forget: (id: string) => void taken.delete(id)
  }
}

/**
 * The recorded turn's state; null when no turn is recorded or under way. Nothing is submitted.
 * A turn of the router's own is settled by `settleRouter` and answers «routed»: asking chooses no chat.
 */
export async function checkOwnerDelivery(
  runtime: OrcaRuntimeService,
  card: HqIntake,
  run: (
    runtime: OrcaRuntimeService,
    request: Parameters<typeof runIntakeTurn>[1]
  ) => ReturnType<typeof runIntakeTurn> = intakeTurn,
  settleRouter?: (operation: string) => Promise<'accepted' | 'rejected' | null>,
  carried?: Parameters<typeof runIntakeTurn>[1]['carried']
) {
  const prior = runtime.pulseIntake().turns.lookup(card)
  if (!prior) {
    // Why: a chat still being started for this card has no recorded turn yet.
    return canLaunchIntake(runtime, card)
      ? null
      : { state: 'pending' as const, sessionId: undefined }
  }
  if (prior.operation.startsWith(HQ_SPLIT_TURN)) {
    // Why: no chat has this turn, and a check that finds none would free a card some projects already have.
    return { state: 'pending' as const, sessionId: undefined }
  }
  if (runtime.pulseIntake().turns.hasProject(prior.operation)) {
    const receipt = (await settleRouter?.(prior.operation).catch(() => null)) ?? null
    if (receipt !== 'rejected' || !runtime.pulseIntake().turns.lookup(card)) {
      const state = receipt === 'accepted' ? ('routed' as const) : (receipt ?? ('pending' as const))
      return { state, sessionId: prior.chat }
    }
  }
  const result = await run(runtime, {
    card,
    scope: prior.scope,
    owner: true,
    target: prior.chat,
    prompt: '',
    ...(carried ? { carried } : {}),
    // Why: the record can go between the two reads, and an unrecorded turn would be submitted anew.
    validate: () => {
      throw new Error('A delivery check submits nothing.')
    }
  }).catch(() => null)
  return result && { ...result, scope: prior.scope }
}
