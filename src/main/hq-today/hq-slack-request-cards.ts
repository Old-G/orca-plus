import { hqIntakeKey, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { answersWaiting } from './hq-intake-answers'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export function hqDirectCard(draft: HqIntakeDraft, prev?: HqIntake): HqIntake {
  return {
    ...draft,
    repoId: null,
    project: null,
    summary: 'Choose a chat or mark this message in Slack.',
    // Why (DM burst, owner 18.12): the card is rebuilt from the draft each poll; the route it was given
    // stays while the burst is the same — a follow-up line is routed again (Codex R1).
    ...(prev?.route && prev.text === draft.text ? { route: prev.route } : {}),
    ...(prev?.noChat && prev.text === draft.text ? { noChat: prev.noChat } : {})
  }
}

/** A DM burst card without one of its folded messages (Codex 18.12: the owner marked it on its own): out
 *  of `more`, and its lines out of the text when the card holds them as they are. */
export function hqDmBurstWithout(card: HqIntake, message: { ts: string; text: string }): HqIntake {
  const { more: _more, ...rest } = card
  const more = (card.more ?? []).filter((ts) => ts !== message.ts)
  const lines = card.text.split('\n')
  const own = message.text.split('\n')
  const at = lines.findIndex((_line, i) => i > 0 && own.every((line, j) => lines[i + j] === line))
  const text =
    at > 0 ? [...lines.slice(0, at), ...lines.slice(at + own.length)].join('\n') : card.text
  return { ...rest, text, ...(more.length ? { more } : {}) }
}

/** DM bursts already sent, taken or handled: their keys and the keys of the messages folded in. */
export function hqClosedDmBursts(
  raised: ReadonlyMap<string, string | null>,
  handled: ReadonlySet<string>
): { heads: Set<string>; members: Set<string> } {
  const heads = new Set<string>()
  const members = new Set<string>()
  for (const [key, payload] of raised) {
    const intake = readHqIntake(payload)
    if (!intake?.directRequest || !(intake.sent || intake.taken || handled.has(key))) {
      continue
    }
    heads.add(key)
    for (const ts of intake.more ?? []) {
      members.add(hqIntakeKey({ channel: intake.channel, ts }))
    }
  }
  return { heads, members }
}

// Only insert new cards. A partial snapshot cannot safely replace the rest of the inbox.
export function saveUnmarkedRequests(
  deps: HqSlackIntakeDeps,
  requests: readonly HqIntakeDraft[],
  since: number
): void {
  if (!deps.addDirect || !deps.localRequests?.()) {
    return
  }
  const seen = new Set(deps.raised().keys())
  const answers = deps.answers?.() ?? []
  const handled = deps.handled?.()
  for (const draft of requests) {
    const key = hqIntakeKey(draft)
    if (
      draft.via !== 'mention' ||
      !draft.directRequest ||
      draft.at < since ||
      seen.has(key) ||
      handled?.has(key) ||
      deps.aiHas?.(draft) ||
      answersWaiting(draft, answers, { loose: false })
    ) {
      continue
    }
    seen.add(key)
    deps.addDirect(hqDirectCard(draft))
  }
}
