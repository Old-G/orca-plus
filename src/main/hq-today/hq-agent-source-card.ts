// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали»): an
// agent passed a ClickUp comment, an email, a GitLab comment or a Slack message on with
// `orca chat send --source <url>` — the Router shows «✓ went to <chat>» with the source and the chat that
// sent it. A send without --source (a Lead and its worker talking) makes no card.
import { parseSlackMessageRef } from '../../shared/hq-waiting-replies'
import { hqExternalRefOfLink, hqExternalServiceName } from '../../shared/hq-intake-external'
import { hqAiTakenCard, type HqAiCardDeps } from './hq-ai-marks-card'
import { hqAiSlackCards } from './hq-ai-marks-deps'
import { hqExternalSentCard, type HqExternalCardDeps } from './hq-external-card'
import { hqExternalCards } from './hq-external-card-deps'
import { hqMailCardsUntilDisconnect } from './hq-mail-forget'

export type HqAgentSourceInput = {
  source: string
  /** What the agent sent — the card's text when the source itself is not read. */
  text: string
  /** The chat that took it. */
  chat: string
  /** The chat that sent it; null from a terminal outside a chat. */
  fromSession: string | null
}

export type HqAgentSourceDeps = {
  slack: () => HqAiCardDeps | null
  external: () => HqExternalCardDeps | null
}

const LIVE_DEPS: HqAgentSourceDeps = { slack: hqAiSlackCards, external: hqExternalCards }

/** Raises the card; what came of it, for tests and logs. */
export async function raiseHqAgentSourceCard(
  input: HqAgentSourceInput,
  deps: HqAgentSourceDeps = LIVE_DEPS
): Promise<string> {
  const slackMessage = parseSlackMessageRef(input.source)
  if (slackMessage) {
    const slack = deps.slack()
    if (!slack) {
      return 'off'
    }
    const from = input.fromSession ? slack.chatTitle(input.fromSession) : null
    return hqAiTakenCard(slack, {
      messages: [slackMessage],
      chat: input.chat,
      via: 'agent',
      from: from ?? input.fromSession
    })
  }
  const ref = hqExternalRefOfLink(input.source)
  const live = deps.external()
  const external = live && ref?.channel === 'gmail' ? hqMailCardsUntilDisconnect(live) : live
  if (!ref) {
    return 'no-ref'
  }
  if (!external) {
    return 'off'
  }
  const from = input.fromSession ? external.chatTitle(input.fromSession) : null
  return hqExternalSentCard(
    external,
    {
      link: input.source,
      // Why the service: the CLI knows the link, not who wrote it; the text is what the agent sent.
      author: hqExternalServiceName(ref.channel),
      text: input.text,
      label: /\b[A-Z][A-Z0-9]+-\d+\b/.exec(input.source)?.[0] ?? null,
      at: 0
    },
    input.chat,
    { via: 'agent', from: from ?? input.fromSession }
  )
}

/** Fire and forget from `chat.send`: a card that fails never fails the send; no --source, no card.
 *  The promise is for tests. */
export function hqChatSendSourceCard(
  params: { source?: string; text: string; callerSessionId?: string },
  chat: string,
  deps: HqAgentSourceDeps = LIVE_DEPS
): Promise<void> | null {
  if (!params.source) {
    return null
  }
  const input = {
    source: params.source,
    text: params.text,
    chat,
    fromSession: params.callerSessionId ?? null
  }
  return raiseHqAgentSourceCard(input, deps)
    .then((outcome) => {
      if (outcome === 'no-ref') {
        console.warn(
          `[hq-agent-source-card] not a ClickUp/Gmail/GitLab/Slack link: ${input.source}`
        )
      }
    })
    .catch((error: unknown) => console.warn('[hq-agent-source-card] card not raised:', error))
}
