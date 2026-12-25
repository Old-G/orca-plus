// Custom build (hq-plus-phone): what a card's buttons do on the phone, through the paths the
// desktop's HQ+ uses — `chat.send` into the card's thread, the bell's done mark, a wait closed as
// `orca pulse wait` does, a bell button pressed in the Mac's window. Approvals are refused by the Mac.
import { HQ_PLUS_REPLY_ACTION, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusAnswerPrompt } from '../../../src/shared/hq-plus-card-words'
import { pulsePermissionAnswer } from '../../../src/shared/pulse-permission'
import { hqReportDecisions } from '../hq/hq-messenger-operations'
import {
  hqBellActionOnDesktop,
  hqVoiceIdea,
  hqVoiceTask,
  hqWaitingClose
} from '../hq/hq-operations'
import { errorText } from '../hq/use-mobile-hq-poll'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { isLogicalClientCutoverError } from '../transport/connection/logical-client-cutover-error'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { HQP_OFFLINE, HQP_UNCONFIRMED } from './hqp-card-settling'
import {
  hqPlusAskHq,
  hqPlusChatSend,
  hqPlusConversationDone,
  hqPlusConversationProject,
  hqPlusJobReply,
  hqPlusMarkDone,
  hqPlusPagesRead,
  hqPlusSkipOwner
} from './hq-plus-phone-operations'

export type HqPlusPhoneResult = { ok: true } | { ok: false; message: string }

const OK: HqPlusPhoneResult = { ok: true }
const REPLY_KEEP = 300
// Why longer than the Mac's own wait (155 s): it answers once the chat has started, or says why not.
export const DESKTOP_PRESS_TIMEOUT_MS = 180_000
// Why: the Mac answers once a chat has the words, and a new chat takes minutes to start.
export const NEW_CHAT_TIMEOUT_MS = 300_000
// Why: a press made without a link must not reach anyone when the link returns.
const NOW_OR_NEVER = { failWhenDisconnected: true }

/** What a failed press says; the two may never be mixed up, or the owner sends the words twice. */
export function pressFailure(error: unknown): string {
  if (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)) {
    return HQP_UNCONFIRMED
  }
  return isHostNotConnectedError(error) ? HQP_OFFLINE : errorText(error)
}

async function attempt(run: () => Promise<HqPlusPhoneResult>): Promise<HqPlusPhoneResult> {
  try {
    return await run()
  } catch (error) {
    return { ok: false, message: pressFailure(error) }
  }
}

export function markHqPlusPhoneDone(
  client: RpcClient,
  card: HqPlusCard,
  action: string,
  afterReply = false
): Promise<HqPlusPhoneResult> {
  const item = card.inbox
  if (!item || (item.doneAt && !afterReply)) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    await runRpcOperation(
      client,
      hqPlusMarkDone,
      {
        id: item.id,
        action,
        ...(item.kind === 'hq-intake' && item.refId ? { confirmedRef: item.refId } : {})
      },
      // Why: the words are with the chat already, so a late mark is still true.
      afterReply ? undefined : NOW_OR_NEVER
    )
    return OK
  })
}

/** The owner's words into the card's thread; then the bell item keeps them for the folded card. */
export function replyOnHqPlusPhoneCard(
  client: RpcClient,
  card: HqPlusCard,
  text: string,
  hqPath: string | null
): Promise<HqPlusPhoneResult> {
  const words = text.trim()
  const address = card.address ?? card.sessionId
  if (!words) {
    return Promise.resolve(OK)
  }
  const entryId = card.entry?.id
  if (card.job && entryId) {
    // Why: a job has no chat; the Mac takes the words to one, or says why it could not.
    return attempt(async () => {
      await runRpcOperation(
        client,
        hqPlusJobReply,
        { entryId, text: words },
        { ...NOW_OR_NEVER, timeoutMs: NEW_CHAT_TIMEOUT_MS }
      )
      return OK
    })
  }
  if (!address) {
    return Promise.resolve({
      ok: false,
      message: 'This has no chat to answer; open it on the Mac.'
    })
  }
  return attempt(async () => {
    await runRpcOperation(
      client,
      hqPlusChatSend,
      {
        address,
        ...(card.address
          ? { text: words, ...(entryId ? { replyTo: entryId } : {}) }
          : {
              // Why exact: with no thread it is this very chat's question, never its successor's.
              text: hqPlusAnswerPrompt(card.title, words),
              exact: true,
              onClosed: 'revive'
            }),
        ...(hqPath ? { callerCwd: hqPath } : {})
      },
      NOW_OR_NEVER
    )
    // Why ignored: the chat has the words; a failed mark shown as a failed answer would have them sent twice.
    await markHqPlusPhoneDone(
      client,
      card,
      `${HQ_PLUS_REPLY_ACTION}${words.slice(0, REPLY_KEEP)}`,
      true
    )
    return OK
  })
}

/** Custom build (agent-permission): the owner's note on a request, to the chat that asked; decides nothing. */
export function tellHqPlusPhoneAsker(
  client: RpcClient,
  card: HqPlusCard,
  { title, note, decided }: { title: string; note: string; decided: boolean },
  hqPath: string | null
): Promise<HqPlusPhoneResult> {
  const address = card.entry?.sessionId ?? card.sessionId
  const entryId = card.entry?.id
  if (client.getState() !== 'connected') {
    return Promise.resolve({ ok: false, message: HQP_OFFLINE })
  }
  return attempt(async () => {
    if (address) {
      await runRpcOperation(
        client,
        hqPlusChatSend,
        {
          address,
          text: pulsePermissionAnswer('note', title, note, decided),
          onClosed: 'revive',
          // Why: the chat that asked, never its successor.
          exact: true,
          ...(hqPath ? { callerCwd: hqPath } : {})
        },
        NOW_OR_NEVER
      )
      return OK
    }
    if (!entryId) {
      return { ok: false, message: 'This card has no request.' }
    }
    await runRpcOperation(
      client,
      hqPlusJobReply,
      { entryId, text: note },
      { ...NOW_OR_NEVER, timeoutMs: NEW_CHAT_TIMEOUT_MS }
    )
    return OK
  })
}

/** Custom build (hq-ledger-sources): «Done» on an MR or a mail thread no other card stands for. */
export function doneHqPlusPhoneConversation(
  client: RpcClient,
  card: HqPlusCard
): Promise<HqPlusPhoneResult> {
  const key = card.conversation?.key
  if (!key) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    await runRpcOperation(client, hqPlusConversationDone, { key }, NOW_OR_NEVER)
    return OK
  })
}

/** Custom build (hq-project-cards): the HQ projects an Unsorted conversation can go to, sorted. */
export async function listHqPlusPhoneProjects(client: RpcClient): Promise<string[]> {
  try {
    const reply = await runRpcOperation(client, hqPlusPagesRead)
    return reply.ok ? reply.pages.map((page) => page.slug).sort() : []
  } catch {
    return []
  }
}

/** Custom build (hq-project-cards): an Unsorted conversation put in a project; its thread keeps it. */
export function setHqPlusPhoneConversationProject(
  client: RpcClient,
  card: HqPlusCard,
  project: string
): Promise<HqPlusPhoneResult> {
  const key = card.conversation?.key
  if (!key) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    await runRpcOperation(client, hqPlusConversationProject, { key, project }, NOW_OR_NEVER)
    return OK
  })
}

/** Custom build (hq-project-cards): «Skip» on a chat's question no bell item stands for. */
export function skipHqPlusPhoneOwner(
  client: RpcClient,
  card: HqPlusCard
): Promise<HqPlusPhoneResult> {
  const id = card.entry?.id
  if (!id) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    await runRpcOperation(client, hqPlusSkipOwner, { id }, NOW_OR_NEVER)
    return OK
  })
}

/** A wait on the owner closes the way `orca pulse wait done|drop` does. */
export function closeHqPlusPhoneWait(
  client: RpcClient,
  card: HqPlusCard,
  status: 'resolved' | 'cancelled'
): Promise<HqPlusPhoneResult> {
  const id = card.entry?.refKind === 'waiting' ? card.entry.refId : null
  if (!id) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    await runRpcOperation(client, hqWaitingClose, { id, status, resolution: 'HQ+' }, NOW_OR_NEVER)
    return OK
  })
}

/** A bell button runs in the Mac's window, where its code lives (a new session, an answer passed on). */
export function runHqPlusPhoneBellAction(
  client: RpcClient,
  card: HqPlusCard,
  actionId: string
): Promise<HqPlusPhoneResult> {
  const item = card.inbox
  if (!item) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    const reply = await runRpcOperation(
      client,
      hqBellActionOnDesktop,
      { itemId: item.id, actionId },
      NOW_OR_NEVER
    )
    return reply.ok ? OK : { ok: false, message: reply.error }
  })
}

/** «Write to HQ»: the question goes to the Ask HQ chat in the Mac's window. */
export function askHqFromPhone(client: RpcClient, text: string): Promise<HqPlusPhoneResult> {
  const words = text.trim()
  if (!words) {
    return Promise.resolve(OK)
  }
  return attempt(async () => {
    const reply = await runRpcOperation(client, hqPlusAskHq, { text: words }, NOW_OR_NEVER)
    return reply.ok ? OK : { ok: false, message: reply.error }
  })
}

/** The voice prompt's «Save to HQ ideas» and «Create in ClickUp». */
export function fileVoicePromptFromPhone(
  client: RpcClient,
  kind: 'idea' | 'task',
  text: string
): Promise<HqPlusPhoneResult> {
  return attempt(async () => {
    const reply = await (kind === 'idea'
      ? runRpcOperation(client, hqVoiceIdea, { text }, NOW_OR_NEVER)
      : runRpcOperation(client, hqVoiceTask, { text }, NOW_OR_NEVER))
    return reply.ok ? OK : { ok: false, message: reply.error }
  })
}

/** The owner's decisions on a report start an HQ chat in the Mac's window. */
export function sendReportDecisionsFromPhone(
  client: RpcClient,
  path: string,
  text: string
): Promise<HqPlusPhoneResult> {
  return attempt(async () => {
    const reply = await runRpcOperation(
      client,
      hqReportDecisions,
      { path, text: text.trim() },
      { ...NOW_OR_NEVER, timeoutMs: DESKTOP_PRESS_TIMEOUT_MS }
    )
    return reply.ok ? OK : { ok: false, message: reply.error }
  })
}
