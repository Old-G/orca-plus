// Custom build (hq-plus-views): one decision on a held message, sent to the Mac.
import type { BoardPreview, BoardRequest } from '../../../src/shared/rpc-contract/hq-board-params'
import { isHostNotConnectedError } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { boardReview } from './hq-plus-phone-operations'
import { NEW_CHAT_TIMEOUT_MS, pressFailure } from './hq-plus-phone-actions'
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

type Ways = {
  look: Extract<BoardRequest, { kind: 'preview' | 'ask' }>
  decide: (pass: BoardPreview) => BoardRequest
  seen: (preview: BoardPreview) => string
  timeoutMs?: number
  /** What an error means when the link was there. */
  failed: (error: unknown) => string
}
export type HqpGoAheadReply = Extract<BoardRequest, { kind: 'answer' }>['reply']

/** Null when it went through, else why not. */
export function answerHeldMessage(
  client: RpcClient,
  shown: BoardPreview,
  reply: HqpApproveReply,
  words: MobileApproveWords
): Promise<string | null> {
  const { draftId } = shown
  return answer(client, shown, words, {
    look: { kind: 'preview', draftId },
    decide: ({ token, expires }) => ({ kind: 'decide', draftId, token, expires, reply }),
    seen: (preview) => shownAs(preview, reply),
    failed: () => words.unconfirmed
  })
}

/** Custom build (agent-permission): the same for a chat's go-ahead request. */
export function answerGoAhead(
  client: RpcClient,
  shown: BoardPreview,
  reply: HqpGoAheadReply,
  words: MobileApproveWords
): Promise<string | null> {
  const { draftId } = shown
  // Why: with no chat of its own, the note goes to a new one, and the Mac says whether that chat took it.
  const carried = !shown.ask?.chat && 'note' in reply && !!reply.note
  return answer(client, shown, words, {
    look: { kind: 'ask', draftId },
    decide: ({ token, expires }) => ({ kind: 'answer', draftId, token, expires, reply }),
    seen: ({ token: _token, expires: _expires, ...all }) => JSON.stringify(all),
    ...(carried ? { timeoutMs: NEW_CHAT_TIMEOUT_MS } : {}),
    // Why the Mac's own words: only they tell a refusal from an answer still on its way.
    failed: pressFailure
  })
}

async function answer(
  client: RpcClient,
  shown: BoardPreview,
  words: MobileApproveWords,
  ways: Ways
): Promise<string | null> {
  // Why: a decision must not be made by the link's return.
  const now = { failWhenDisconnected: true }
  const decide = (pass: BoardPreview) =>
    runRpcOperation(client, boardReview, ways.decide(pass), {
      ...now,
      ...(ways.timeoutMs ? { timeoutMs: ways.timeoutMs } : {})
    })
  const lost = (error: unknown, otherwise: string) =>
    isHostNotConnectedError(error) ? HQP_OFFLINE : otherwise
  try {
    let result = await decide(shown)
    // Why only here: `changed` is the one answer that says nothing was done, so one more try is safe.
    if (result.kind === 'changed' && !result.why) {
      let fresh
      try {
        fresh = await runRpcOperation(client, boardReview, ways.look, now)
      } catch (error) {
        return lost(error, words.changed)
      }
      if (fresh.kind !== 'preview') {
        result = fresh
      } else if (
        fresh.preview.draftId === shown.draftId &&
        ways.seen(fresh.preview) === ways.seen(shown)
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
    return lost(error, ways.failed(error))
  }
}
