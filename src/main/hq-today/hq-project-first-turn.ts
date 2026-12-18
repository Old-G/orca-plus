import { dispatchResult } from './hq-intake-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { submitNativeTurn } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqChatTabIds } from '../hq-sessions/hq-session-live'
import type { HqBackgroundChatLaunch } from './hq-background-chat'

type Chat = Extract<HqBackgroundChatLaunch, { ok: true }>

type Opening = { chat: Chat; messageId: string }
const opening = new Map<string, Opening>()
export const pendingOpening = (key: string) => opening.get(key)
export const openingKey = (repoId: string, parent?: string) => JSON.stringify([repoId, parent])

/** A second click checks the first send. An unconfirmed prompt never authorizes lead reuse. */
export async function initialize(
  runtime: OrcaRuntimeService,
  store: Store,
  key: string,
  launch: () => Promise<Chat>,
  role: 'lead' | 'worker',
  prompt: string,
  discard: (chat: Chat) => Promise<void>
): Promise<Chat> {
  const prior = opening.get(key)
  if (prior) {
    const current = runtime.pulseGetSession(prior.chat.sessionId)
    if (
      !current ||
      hqSessionClosed(current) ||
      current.worktreeId !== prior.chat.worktreeId ||
      !hqChatTabIds(store)?.has(prior.chat.sessionId)
    ) {
      opening.delete(key)
      throw new Error('The project chat closed before confirmation.')
    }
  }
  const chat = prior?.chat ?? (await launch())
  const { sessionId } = chat
  let messageId = prior?.messageId ?? mintAgentSessionOperationId(Date.now())
  let state: ReturnType<typeof dispatchResult> = 'pending'
  if (!prior) {
    const reply = await submitNativeTurn(sessionId, prompt, 'hq-project', messageId).catch(
      () => undefined
    )
    if (reply === null || reply?.kind === 'refused') {
      state = 'rejected'
    } else if (reply?.kind === 'queued') {
      messageId = reply.queued.messageId
      state = dispatchResult(reply)
    } else if (reply) {
      messageId = reply.submission?.clientMessageId ?? reply.clientMessageId
      if (reply.submission) {
        state = dispatchResult({ clientMessageId: messageId, submission: reply.submission })
      }
    }
  }
  if (state === 'pending') {
    const host = getStructuredAgentSessionHost()
    const result = await host
      ?.waitForSendSettlement(sessionId, messageId, {
        budgetMs: 1500,
        until: 'dispatched'
      })
      .catch(() => undefined)
    if (host === getStructuredAgentSessionHost()) {
      state = dispatchResult(result?.value)
    }
  }
  const pulse = runtime.pulseChats()
  if (state === 'pending') {
    opening.set(key, { chat, messageId })
    pulse.clearRole(sessionId)
    throw new Error('The first message is awaiting confirmation. Click again to check its status.')
  }
  opening.delete(key)
  if (state === 'rejected') {
    pulse.clearRole(sessionId)
    await discard(chat)
    throw new Error('The provider rejected the first message. The project chat did not start.')
  }
  if (prior) {
    pulse.setRole({ sessionId, role, at: Date.now() })
  }
  return chat
}
