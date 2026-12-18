import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import { answersWaiting } from './hq-intake-answers'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export function hqDirectCard(draft: HqIntakeDraft, prev?: HqIntake): HqIntake {
  return {
    ...draft,
    repoId: null,
    project: null,
    summary: 'Choose a chat or mark this message in Slack.',
    // Why (DM burst, owner 18.12): the card is rebuilt from the draft each poll; the route it was given stays.
    ...(prev?.route ? { route: prev.route } : {}),
    ...(prev?.noChat ? { noChat: prev.noChat } : {})
  }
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
