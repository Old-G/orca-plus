// Custom build (hq-plus-ui): HQ+'s feed — the week's journal with the bell items it draws. Its own file
// since T8b (the methods file had outgrown its line budget).
import { basename } from 'node:path'
import { readBoardLabels } from '../../../hq-today/hq-board-labels'
import { resolveProjectIdentity } from '../../../../shared/hq-project-key'
import { PULSE_BELL_KIND, readPulseBellSessionId } from '../../../../shared/pulse-bell'
import { defineMethod } from '../core'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import {
  HqChatOpenedParams,
  HqClosedDidParams,
  HqFeedParams,
  HqStoppedSeenParams
} from '../../../../shared/rpc-contract/hq-journal-params'
import { hqPlusFeedInbox, hqPlusFeedKeep } from '../../../../shared/hq-plus-feed-inbox'
import {
  HQ_JOURNAL_MAX_LIMIT,
  HQ_OWNER_WORDS_UNDELIVERED_SOURCE
} from '../../../../shared/hq-journal'
import { HQ_FEED_DEFAULT_LIMIT, HQ_PLUS_FEED_WINDOW_MS } from '../../../../shared/hq-plus-screen'
import {
  HQ_PLUS_CARD_KINDS,
  hqPlusAsksOwner,
  isHqPlusOwnerMessage
} from '../../../../shared/hq-plus-log'
import { withStoppedLines } from '../../../hq-today/hq-stopped-lines'
import { closedChatsDid } from '../../../hq-today/hq-closed-did'
import { stoppedLinesOf } from '../../../hq-today/hq-status-lines'
import { readHqFinishedChat } from '../../../../shared/hq-chat-history'
import type { HqJournalEntry } from '../../../../shared/hq-journal'
import type { PulseInboxItem } from '../../../../shared/pulse-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { HqFeedDeltaEncoder } from './hq-feed-delta-encoder'
import { hqFeedMechanical } from '../../../../shared/hq-feed-mode'
import { HQ_FEED_NO_LEDGER, hqFeedModelCard } from '../../../../shared/hq-feed-mechanical'

// Custom build (p1c-feed-delta): one per process; a screen that names a version gets only the change.
const deltas = new HqFeedDeltaEncoder()

export const HQ_STOPPED_SEEN_METHOD = defineMethod({
  name: 'hq.stoppedSeen',
  callers: { phone: 'paired-desktop', teammate: 'refused' },

  permission: 'workspace',
  share: 'not-shared',
  params: HqStoppedSeenParams,
  handler: async ({ sessionId }, { runtime }) => {
    runtime.pulseStoppedLineSeen(sessionId)
    return { ok: true as const }
  }
})

export const HQ_CLOSED_DID_METHOD = defineMethod({
  name: 'hq.closedDid',
  callers: { phone: 'refused', teammate: 'refused' },

  permission: 'workspace',
  share: 'not-shared',
  params: HqClosedDidParams,
  handler: async ({ sessionIds }) => ({ did: await closedChatsDid(sessionIds) })
})

export const HQ_CHAT_OPENED_METHOD = defineMethod({
  name: 'hq.chatOpened',
  callers: { phone: 'refused', teammate: 'refused' },

  permission: 'workspace',
  share: 'not-shared',
  params: HqChatOpenedParams,
  handler: async ({ sessionId, byOwner }, { runtime }) => {
    runtime.pulseChatEvents().opened(sessionId, byOwner, Date.now())
    return { ok: true as const }
  }
})

/** Which chat each asking chat continues: an answer begun for the older one is offered to the newer. */
function handoffsOf(
  runtime: OrcaRuntimeService,
  entries: readonly HqJournalEntry[],
  inbox: readonly PulseInboxItem[]
) {
  const asking = [
    ...entries.flatMap((e) =>
      e.needs.startsWith('owner') && e.status === 'open' ? e.sessionId : []
    ),
    ...inbox.flatMap((item) =>
      item.doneAt ? [] : (readHqFinishedChat(item)?.sessionId ?? readPulseBellSessionId(item.refId))
    )
  ]
  return runtime
    .pulseChats()
    .handoffsBehind([...new Set(asking.filter((id): id is string => id !== null))])
}

export const HQ_FEED_METHOD = defineMethod({
  name: 'hq.feed',
  callers: { phone: 'paired-desktop', teammate: 'refused' },

  permission: 'workspace',
  share: 'not-shared',
  params: HqFeedParams,
  handler: async (params, context) => {
    // Why: the owner's cards hold words no chat was given; agents read `orca hq events`, which leaves them out.
    if (!isPersonRpcCaller(context)) {
      throw new Error('hq.feed is the owner’s screen. Read the journal with `orca hq events`.')
    }
    const { runtime } = context
    if (params.headquarters) {
      const { room, board } = params.headquarters
      const root = runtime.parts.host.requireStore().getSettings().hqPath
      // Why: a card's project must not change with the room filter, so the whole catalog is read.
      const names = await readBoardLabels(root, null)
      const hqProject = root ? basename(root) : null
      const works = runtime.pulseHeadquarters(room)
      const data = await stoppedLinesOf(runtime, room, 'headquarters').then(
        (lines) => withStoppedLines(works, lines),
        (error: unknown) => {
          console.warn('[hq-stopped-line] the lines could not be read:', error)
          return works
        }
      )
      const snapshot =
        names && root === runtime.parts.host.requireStore().getSettings().hqPath
          ? {
              ...data,
              projectIndex: { projects: names.projects, parents: names.parents, hqProject },
              cards: data.cards.map((card) => {
                const identity = resolveProjectIdentity(names, {
                  plan: card.plan,
                  room: card.room,
                  project: card.project,
                  hqProject
                })
                return identity
                  ? { ...card, projectLabel: identity.label, projectKey: identity.key }
                  : card
              })
            }
          : data
      const store = board ? runtime.parts.host.openedAgentSessionRecordStore() : null
      const hostOf = (id: string | null, workspace: string | null) => {
        if (!store || !id || !workspace) {
          return null
        }
        const location = store.getRecord(id)?.location
        if (!location) {
          return null
        }
        const key =
          location.workspaceKind === 'folder' && !location.workspaceId.startsWith('folder:')
            ? `folder:${location.workspaceId}`
            : location.workspaceId
        return workspace === key ? location.executionHostId : null
      }
      const headquarters = board
        ? {
            ...snapshot,
            cards: snapshot.cards.map((card) => ({
              ...card,
              executionHostId: hostOf(card.lead, card.worktreeId),
              related: card.related?.map((chat) => ({
                ...chat,
                executionHostId: hostOf(chat.sessionId, chat.worktreeId)
              }))
            }))
          }
        : snapshot
      const decisionIds = new Set(headquarters.cards.flatMap((c) => c.decisions.map((d) => d.id)))
      const entries = board
        ? runtime
            .pulseListJournal({ needs: 'owner', status: 'open', limit: HQ_JOURNAL_MAX_LIMIT })
            .filter((e) => decisionIds.has(e.id) && (!room || e.workspace === room))
        : []
      const mechanical = board && hqFeedMechanical(runtime.parts.host.requireStore().getSettings())
      const links = new Set(
        entries.flatMap((e) => (e.refId ? [JSON.stringify([e.refKind, e.refId])] : []))
      )
      const inbox = board
        ? (await runtime.pulseReadInbox(false)).filter((item) => {
            if (!HQ_PLUS_CARD_KINDS.has(item.kind) || (mechanical && hqFeedModelCard(item))) {
              return false
            }
            // Why: a finished turn that asks nothing is no card there, yet was 95% of these rows' weight.
            if (
              item.kind === PULSE_BELL_KIND.agentFinished &&
              !hqPlusAsksOwner(item.body) &&
              !links.has(JSON.stringify(['inbox', item.id]))
            ) {
              return false
            }
            if (room === null) {
              return true
            }
            const session = readPulseBellSessionId(item.refId)
            if (session) {
              return runtime.pulseGetSession(session)?.workspace === room
            }
            return (
              links.has(JSON.stringify(['inbox', item.id])) ||
              links.has(JSON.stringify([item.refKind, item.refId]))
            )
          })
        : []
      const continues = handoffsOf(runtime, entries, inbox)
      return { entries, sessions: [], inbox, now: Date.now(), headquarters, continues }
    }
    const recent = runtime.pulseListJournal({
      since: params.since,
      limit: Math.min(params.limit ?? HQ_FEED_DEFAULT_LIMIT, HQ_JOURNAL_MAX_LIMIT)
    })
    // Why: what waits on the owner stays on his screen however old it is.
    const yours = runtime.pulseListJournal({
      needs: 'owner',
      status: 'open',
      limit: HQ_JOURNAL_MAX_LIMIT
    })
    // Why: a decision raised before the newest rows and settled since keeps its card in place.
    const decided = runtime.pulseListJournal({
      needs: 'owner',
      since: params.since,
      limit: HQ_JOURNAL_MAX_LIMIT
    })
    // Why: an older question the owner answered since is settled, yet its card stays in place.
    const seen = new Set(recent.map((entry) => entry.id))
    const answered = recent.flatMap((entry) => {
      const asked =
        isHqPlusOwnerMessage(entry) && entry.replyTo && !seen.has(entry.replyTo)
          ? runtime.pulseGetJournalEntry(entry.replyTo)
          : null
      return asked?.needs.startsWith('owner:') ? [asked] : []
    })
    // Custom build (hq-owner-words): why his words on an open card reached no chat, however old it is.
    const undelivered = runtime.pulseListJournal({
      source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
      status: 'open',
      limit: HQ_JOURNAL_MAX_LIMIT
    })
    const entries = [...recent]
    for (const entry of [...yours, ...decided, ...answered, ...undelivered]) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id)
        entries.push(entry)
      }
    }
    const addresses = [
      ...new Set(entries.flatMap((entry) => (entry.address ? [entry.address] : [])))
    ]
    // Custom build (hq-feed-mechanical): the model readers' cards stay in the base, out of the feed.
    const mechanical = hqFeedMechanical(runtime.parts.host.requireStore().getSettings())
    const shown = (item: { kind: string; refId: string | null }): boolean =>
      HQ_PLUS_CARD_KINDS.has(item.kind) && !(mechanical && hqFeedModelCard(item))
    const open = (await runtime.pulseReadInbox(false)).filter(shown)
    const openIds = new Set(open.map((item) => item.id))
    // Custom build (t8b-feed-sql): the file returns only the settled rows the feed keeps.
    const settled = (
      await runtime.pulseReadInbox(true, {
        ...(params.since === undefined ? {} : { since: params.since }),
        kinds: [...HQ_PLUS_CARD_KINDS],
        ...(params.settledSince === undefined
          ? {}
          : { keep: hqPlusFeedKeep(entries, params.settledSince) })
      })
    ).filter((item) => shown(item) && !openIds.has(item.id))
    const result = {
      entries,
      continues: handoffsOf(runtime, entries, open),
      sessions: addresses.flatMap((address) => runtime.pulseListSessionsByAddress(address)),
      inbox: hqPlusFeedInbox([...open, ...settled], entries, params.settledSince),
      now: Date.now(),
      // Custom build (hq-ledger-feed): what folds the feed's cards by conversation.
      ledger: mechanical
        ? HQ_FEED_NO_LEDGER
        : runtime.pulseListLedgerFeed(params.since ?? Date.now() - HQ_PLUS_FEED_WINDOW_MS)
    }
    // Why: without `delta` (the phone, an older screen) the answer is the whole feed as before.
    return params.delta === undefined ? result : { delta: deltas.encode(result, params.delta) }
  }
})
