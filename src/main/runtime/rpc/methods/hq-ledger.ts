// Custom build (hq-ledger-sources): the owner's word on a request-ledger conversation from its card in
// HQ+ — «Done» on an MR or a mail thread no other card stands for.
import { hqRouterAutoThresholds } from '../../../../shared/hq-router-auto'
import type { HqWorkDoneResult, HqWorkReturnResult } from '../../../../shared/hq-work-done'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, type RpcContext } from '../core'
import {
  HqAccuracyParams,
  HqRouteExplainParams,
  HqAttributionSkipParams,
  HqAttributionTakeParams,
  HqConversationDoneParams,
  HqConversationNotInWorkParams,
  HqConversationToWorkParams,
  HqConversationUnsentParams,
  HqWorkDoneParams,
  HqWorkReturnParams
} from '../../../../shared/rpc-contract/hq-journal-params'
import { hqRouteExplainKey } from '../../../../shared/hq-route-explain'
import { hqIntakeBellItem } from '../../../../shared/hq-slack-intake'
import { hqIntakeOfConversation } from '../../../hq-today/hq-ledger-cards'
import { HQ_SEND_TO_CHAT_MAX, hqRecordSentToChat } from '../../../hq-today/hq-ledger-sent-to-chat'

/** Only the owner's window or phone: neither the CLI, nor a chat, nor a plugin accepts for him. */
function ownerAccepts(context: RpcContext): void {
  if (!isPersonRpcCaller(context)) {
    throw new Error('Only the owner accepts a task or takes it back, on the Progress screen.')
  }
}

export const HQ_LEDGER_METHODS = [
  defineMethod({
    name: 'hq.workDone',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWorkDoneParams,
    handler: ({ tasks }, context): HqWorkDoneResult => {
      ownerAccepts(context)
      return context.runtime.pulseWorkStages().accept(tasks)
    }
  }),
  defineMethod({
    name: 'hq.workReturn',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWorkReturnParams,
    handler: ({ acceptedIds }, context): HqWorkReturnResult => {
      ownerAccepts(context)
      return context.runtime.pulseWorkStages().takeBack(acceptedIds)
    }
  }),
  defineMethod({
    name: 'hq.conversationDone',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqConversationDoneParams,
    handler: (params, { runtime, caller }) => {
      // Why: Done is the owner's; only his own window or paired phone gives it, never the CLI or a chat.
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner closes a conversation, from HQ+ on the Mac or the phone.')
      }
      if (params.sentTo) {
        return hqRecordSentToChat(
          {
            ingest: (signal) => runtime.pulseIngestLedger(signal),
            owesMore: (key) => runtime.pulseListLedgerUnsent(key, 1).length > 0,
            close: (key) => runtime.pulseCloseLedgerConversation(key),
            now: Date.now
          },
          params.key,
          params.sentTo
        )
      }
      return { closed: runtime.pulseCloseLedgerConversation(params.key) }
    }
  }),
  defineMethod({
    name: 'hq.conversationUnsent',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqConversationUnsentParams,
    handler: (params, { runtime, caller }) => {
      // Why owner only: the people's words go on from here into a chat, and only his click sends them.
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner sends comments to a chat, from HQ+.')
      }
      return { messages: runtime.pulseListLedgerUnsent(params.key, HQ_SEND_TO_CHAT_MAX) }
    }
  }),
  // Custom build (hq-ledger-cutover, owner 03.11): a Slack conversation with no card of its own still
  // goes to a project or chat — its «To work» card is made, or the one already there is given.
  defineMethod({
    name: 'hq.conversationToWork',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqConversationToWorkParams,
    handler: (params, { runtime, caller }) => {
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner takes a conversation to work, from HQ+.')
      }
      const row = runtime.pulseAttribution().card(params.key)
      const intake = row
        ? hqIntakeOfConversation(row, runtime.pulseAttribution().drafts.of(row.id))
        : null
      if (!intake) {
        throw new Error('This conversation has no Slack message to take to work.')
      }
      return { item: runtime.pulseAddInboxItem(hqIntakeBellItem(intake)).record }
    }
  }),
  // Custom build (hq-in-work, plan 20.11): «Not in work» brings the card back and counts the guess as
  // wrong — the owner's word, so only from his window or paired phone.
  defineMethod({
    name: 'hq.conversationNotInWork',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqConversationNotInWorkParams,
    handler: (params, { runtime, caller }) => {
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner says a conversation is not in work, from HQ+.')
      }
      return { back: runtime.pulseClearConversationInWork(params.conversationId) }
    }
  }),
  // Custom build (hq-attribution-log, owner 03.11): the owner's own choices are what get counted, so
  // only his window or paired phone writes them.
  defineMethod({
    name: 'hq.attributionTake',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAttributionTakeParams,
    handler: (params, { runtime, caller }) => {
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner records what he chose, from HQ+ on the Mac or the phone.')
      }
      runtime.pulseNoteAttributionTake(params)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'hq.attributionSkip',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAttributionSkipParams,
    handler: (params, { runtime, caller }) => {
      if (caller?.kind !== 'desktop' && caller?.kind !== 'paired-device') {
        throw new Error('Only the owner records what he chose, from HQ+ on the Mac or the phone.')
      }
      runtime.pulseNoteAttributionSkip(params.key)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'hq.accuracy',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAccuracyParams,
    handler: (params, { runtime }) =>
      runtime.pulseAttributionAccuracy(Date.now() - (params.days ?? 14) * 24 * 60 * 60_000)
  }),
  // Custom build (hq-router T0, owner 28.11): how the 👾 router's cards ended, per route class.
  defineMethod({
    name: 'hq.routerStats',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAccuracyParams,
    handler: (params, { runtime }) =>
      runtime.pulseRouterStats(
        params.days ?? 30,
        hqRouterAutoThresholds(runtime.parts.host.requireStore().getSettings().hqRouterAuto)
      )
  }),
  // Router v4 T1: one 👾's chain — each signal as of the mark, the chat it points to, why, the outcome.
  defineMethod({
    name: 'hq.routeExplain',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqRouteExplainParams,
    handler: (params, { runtime }) => {
      const key = hqRouteExplainKey(params.target)
      if (!key) {
        throw new Error(
          `Not a Slack message link or router key: ${params.target} (e.g. slack:C123:1796000000.000100)`
        )
      }
      return runtime.pulseRouterExplain(key)
    }
  })
]
