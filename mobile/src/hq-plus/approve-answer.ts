// Custom build (hq-plus-views): one decision on a held message, sent to the Mac.
import type { BoardPreview } from '../../../src/shared/rpc-contract/hq-board-params'
import { isHostNotConnectedError } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { boardReview } from './hq-plus-phone-operations'
import { HQP_OFFLINE } from './hqp-card-settling'
import type { MobileApproveWords } from './mobile-approve-copy'
import type { HqpApproveReply } from './MobileApproveDecision'

/** What was on the screen when the owner pressed, less the pass that wears out by itself. */
function shownAs(preview: BoardPreview, reply: HqpApproveReply): string {
  const { token: _token, expires: _expires, ...all } = preview
  if (reply.action === 'approve' || reply.action === 'edit') {
    return JSON.stringify(all)
  }
  const { place, title, body, target, thread, source } = all
  return JSON.stringify([place, title, body, target, thread, source])
}

/** Null when it went through, else why not. */
export async function answerHeldMessage(
  client: RpcClient,
  shown: BoardPreview,
  reply: HqpApproveReply,
  words: MobileApproveWords
): Promise<string | null> {
  const { draftId } = shown
  // Why: a decision must not be made by the link's return.
  const now = { failWhenDisconnected: true }
  const decide = ({ token, expires }: BoardPreview) =>
    runRpcOperation(client, boardReview, { kind: 'decide', draftId, token, expires, reply }, now)
  const lost = (error: unknown, otherwise: string) =>
    isHostNotConnectedError(error) ? HQP_OFFLINE : otherwise
  try {
    let result = await decide(shown)
    // Why only here: `changed` is the one answer that says nothing was done, so one more try is safe.
    if (result.kind === 'changed' && !result.why) {
      let fresh
      try {
        fresh = await runRpcOperation(client, boardReview, { kind: 'preview', draftId }, now)
      } catch (error) {
        return lost(error, words.changed)
      }
      if (fresh.kind !== 'preview') {
        result = fresh
      } else if (
        fresh.preview.draftId === draftId &&
        shownAs(fresh.preview, reply) === shownAs(shown, reply)
      ) {
        result = await decide(fresh.preview)
      }
    }
    if (result.kind === 'saved') {
      return null
    }
    if (result.kind === 'denied') {
      return words.denied
    }
    return result.kind === 'changed' && result.why ? words.macOnly : words.changed
  } catch (error) {
    return lost(error, words.unconfirmed)
  }
}
