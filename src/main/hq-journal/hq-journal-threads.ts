// Custom build (hq-plus-reports): threads — every chat working on one `<project>/<task>` address and
// what was said there. A chat reports its turn (`orca hq report`), reads a thread (`orca hq
// thread`), and hands a message to another chat's thread (`orca chat send`), with the quote of
// what it answers. A handoff keeps the address, so the next chat continues the same thread.
import { randomUUID } from 'node:crypto'
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_MAX_LIMIT,
  HQ_JOURNAL_REPORT_SOURCE,
  hqJournalTitle,
  isHqThreadAddress,
  type HqChatSendResult,
  type HqJournalEntry,
  type HqJournalInput,
  type HqReportInput,
  type HqReportResult,
  type HqSession,
  type HqThreadResult
} from '../../shared/hq-journal'
import type { HqChatLinkVia } from '../../shared/hq-chat-links'
import type { HqChatRole } from '../../shared/hq-chat-role'
import { HQ_ROUTING_KIND, type HqSettleResult } from '../../shared/hq-routing'
import { findPersonByName } from '../../shared/hq-pulse-snapshot'
import type { PulsePerson, PulsePersonInput } from '../../shared/pulse-types'
import { hqJournalLink, journalEntryAsInput } from './hq-journal-adapters'
import type { HqThreadsPulseBase } from './hq-journal-collect'
import type { HqCaller, HqCallerScope } from './hq-journal-rooms'
import { hqNewChatAddress } from './hq-journal-chat-role'
import { hqHandOff } from './hq-journal-handoff'
import type { HqLeadBatch } from './hq-lead-batch'
import { createHqSend, HQ_JOURNAL_OFF as JOURNAL_OFF, hqRoomOf as roomOf } from './hq-journal-send'
import type { HqSendOnClosed } from './hq-journal-send-live'
import type { HqPhoneSendDeps } from './hq-phone-send'
import type { HqLeadOfAsk, HqLeadSuccessorAsk } from './hq-lead-of'
import type { HqLeadResult } from '../../shared/hq-lead-of'

export type HqThreadsDeps = {
  enabled: () => boolean
  onReport?: (entry: HqJournalEntry) => void
  /** Custom build (handoff-on-screen, T24): told once of each handoff, whichever path started it. */
  onHandoff?: (fromSessionId: string, toSessionId: string) => void
  scope: (caller: HqCaller) => Promise<HqCallerScope>
  pulse: HqThreadsPulseBase & {
    deliverySession?: (id: string) => string | null
    /** LB1: every chat that had this one's work, in order; null when two chats continue one. */
    recordedChain?: (id: string) => string[] | null
    listSessionsByAddress: (address: string) => HqSession[]
    getEntry: (id: string) => HqJournalEntry | null
    listPeople: () => PulsePerson[]
    upsertPerson: (input: PulsePersonInput) => PulsePerson
    /** Custom build (hq-plus-chat-tree): which chat handed which one work. */
    linkChat?: (input: {
      sessionId: string
      parentSessionId: string
      via: HqChatLinkVia
      at: number
    }) => boolean
    /** Custom build (hq-chat-roles): the role a chat was launched with; a handoff carries it on. */
    roleOf?: (sessionId: string) => HqChatRole | null
    setRole?: (input: { sessionId: string; role: HqChatRole; at: number }) => void
    /** Custom build (hq-chat-pin, owner 19.12): a pinned chat's messages are never batched. */
    isPinned?: (sessionId: string) => boolean
  }
  /** The chat's name, as its tab shows it. */
  sessionName: (sessionId: string) => string | null
  sessionWorkspace: (sessionId: string) => string | null
  sessionLocation?: (sessionId: string) => string | null
  /** True once the native chat took the turn, sent or queued. With `operationId`, a retry under the same
   *  id replays the first answer, and a turn the chat refused after admission throws. */
  deliver: (
    sessionId: string,
    prompt: string,
    validate?: () => void,
    operationId?: string
  ) => Promise<boolean>
  /** Asks the Orca+ window to bring a closed chat back; false when no window can. */
  reopen: (sessionId: string, worktreeId: string) => boolean
  wait: (ms: number) => Promise<void>
  now: () => number
  /** Custom build (hq-lead-batch): where a Lead's messages from other chats wait for one turn. */
  leadBatch?: HqLeadBatch
  /** Custom build (chat-send-live, A2): the chats with a tab open; null when they could not be read. */
  openTabs?: () => ReadonlySet<string> | null
  /** Custom build (hq-lead-of, A1): the Lead of a chat's plan (`orca hq lead`, `orca chat send lead`). */
  leadOf?: (ask: HqLeadOfAsk) => Promise<HqLeadResult>
  /** Custom build (hq-lead-successor, R3a): the Lead that took over a plan from this chat, as the plan's
   *  «Lead chat:» line says; null while it still leads or nobody took over. */
  leadSuccessor?: (ask: HqLeadSuccessorAsk) => Promise<HqLeadResult | null>
  /** Custom build (hq-cold-handoff, L3): a new chat that took the message for a cold chat instead; null
   *  delivers it as before. */
  coldHandoff?: (request: {
    sessionId: string
    work: string
    from: string | null
    /** Hands the new chat its first turn instead of the dispatcher's own delivery. */
    deliver?: (sessionId: string, prompt: string) => Promise<boolean>
  }) => Promise<string | null>
  /** Custom build (hq-phone-press): how a phone's message goes, and is taken back once it is unpaired. */
  phoneSend?: HqPhoneSendDeps
}

export type HqThreads = {
  report: (caller: HqCaller, input: HqReportInput) => Promise<HqReportResult>
  thread: (caller: HqCaller, address?: string) => Promise<HqThreadResult>
  /** `address` is a thread's `<project>/<task>` or a chat's session id. */
  send: (
    caller: HqCaller,
    message: {
      address: string
      text: string
      replyTo?: string
      onClosed?: HqSendOnClosed
      /** To the session id `address` names, never to a chat that continues or replaces it. */
      exact?: boolean
      /** With `exact`: one delivery however often it is retried; the journal keeps one row for it. */
      operationId?: string
      /** Custom build (hq-phone-press): sent from a phone; whether it is still paired, asked until the chat takes it. */
      phonePaired?: () => boolean
    }
  ) => Promise<HqChatSendResult>
  /** Custom build (hq-lead-of, A1): the Lead of the caller's plan, or of `plan`. */
  lead: (caller: HqCaller, plan?: string) => Promise<HqLeadResult>
  /** A handoff's new chat takes over the old one's thread; false when nothing was written (HQ+ off,
   *  or Orca+ never saw the old chat). */
  handoff: (fromSessionId: string, toSessionId: string) => boolean
  /** Custom build (hq-plus-routing): a chat closes an open row it was handed, with why. */
  settle: (caller: HqCaller, input: HqSettleInput) => Promise<HqSettleResult>
}

export type HqSettleInput = {
  id: string
  status: 'done' | 'dropped'
  commit?: string
  why?: string
}

const SETTLE_SOURCE = 'chat-settle'
const COMMIT = /^[0-9a-f]{7,40}$/

/** A room's chat sees its room only; HQ+ sees every room. */
const HQ_JOB_THREAD_PREFIX = 'job/'

function visible(scope: HqCallerScope, workspace: string): boolean {
  return scope.kind === 'overview' || scope.room === workspace
}

export function createHqThreads(deps: HqThreadsDeps): HqThreads {
  /** `person:<id>` for a name or id, adding the person when the name is new. */
  const personNeeds = (value: string): string => {
    const wanted = value.replace(/^person:/, '').trim()
    const people = deps.pulse.listPeople()
    const found = people.find((person) => person.id === wanted) ?? findPersonByName(people, wanted)
    return `person:${(found ?? deps.pulse.upsertPerson({ name: wanted })).id}`
  }

  const addressFor = (scope: HqCallerScope, sessionId: string, asked?: string): string => {
    if (asked) {
      if (!isHqThreadAddress(asked)) {
        throw new Error(`--address takes <project>/<task> in lower-case latin, got "${asked}"`)
      }
      return asked
    }
    const session = deps.pulse.getSession(sessionId)
    const known = session?.address
    const project = scope.kind === 'room' ? (scope.project ?? session?.project ?? null) : 'hq'
    return known ?? hqNewChatAddress(deps, project, sessionId)
  }

  return {
    async report(caller, input) {
      if (!deps.enabled()) {
        throw new Error(JOURNAL_OFF)
      }
      const scope = await deps.scope(caller)
      const sessionId = scope.sessionId
      if (!sessionId) {
        throw new Error('orca hq report runs inside an Orca chat; this shell has no chat session.')
      }
      const address = addressFor(scope, sessionId, input.address)
      const needs = input.ask
        ? 'owner:decide'
        : input.blockedBy
          ? personNeeds(input.blockedBy)
          : 'nobody'
      const options = input.options?.filter((option) => option.trim()) ?? []
      const body = [
        `Done: ${input.done}`,
        input.ask
          ? `Question: ${input.ask}${options.length > 0 ? ` (options: ${options.join(' | ')})` : ''}`
          : null,
        input.next ? `Next: ${input.next}` : null,
        input.blockedBy ? `Waiting on: ${input.blockedBy.replace(/^person:/, '')}` : null
      ]
        .filter((line): line is string => line !== null)
        .join('\n')
      const at = deps.now()
      const workspace = roomOf(scope)
      const project = scope.kind === 'room' ? scope.project : null
      deps.pulse.noteSessions([
        {
          sessionId,
          address,
          agent: null,
          worktreeId: scope.worktreeId,
          workspace,
          project,
          state: needs === 'nobody' ? 'done' : 'waiting',
          contextPct: null,
          parentSessionId: null,
          taskRef: null,
          at
        }
      ])
      const dedupeKey = `${HQ_JOURNAL_REPORT_SOURCE}:${sessionId}:${at}:${randomUUID()}`
      const row: HqJournalInput = {
        workspace,
        placement: 'firm',
        kind: HQ_JOURNAL_KIND.chatReport,
        at,
        project,
        address,
        sessionId,
        personId: needs.startsWith('person:') ? needs.slice('person:'.length) : null,
        title: hqJournalTitle(input.ask ? `${input.done} — ${input.ask}` : input.done),
        body,
        needs,
        status: needs === 'nobody' ? 'done' : 'open',
        replyTo: null,
        refKind: 'session',
        refId: sessionId,
        links: (input.links ?? []).flatMap((link) => hqJournalLink(link)),
        source: HQ_JOURNAL_REPORT_SOURCE,
        dedupeKey,
        // Why: a chat's newer report answers for it; its older open question is no one's move now.
        supersedes: true
      }
      deps.pulse.record([row])
      const entry = deps.pulse.list({ dedupeKey, limit: 1 })[0]
      if (!entry) {
        throw new Error('The report was not recorded.')
      }
      deps.onReport?.(entry)
      return { entry, address }
    },

    async thread(caller, asked) {
      const scope = await deps.scope(caller)
      const own = scope.sessionId ? deps.pulse.getSession(scope.sessionId)?.address : null
      const address = asked ?? own
      if (!address) {
        throw new Error('This chat has no thread yet; its first `orca hq report` names one.')
      }
      // Custom build (hq-closed-loop): a background job (no chat) reads its own thread from any room.
      // Why: only a caller of no chat, workspace or project (a launchd script); a terminal in a project keeps its room.
      const unplaced =
        !scope.sessionId && !scope.worktreeId && (scope.kind === 'overview' || !scope.project)
      const jobReads = unplaced && address.startsWith(HQ_JOB_THREAD_PREFIX)
      const seen = (workspace: string): boolean => jobReads || visible(scope, workspace)
      const entries = deps.pulse
        .list({
          address,
          withoutUnsentWords: true,
          oldestFirst: true,
          limit: HQ_JOURNAL_MAX_LIMIT
        })
        .filter((entry) => seen(entry.workspace))
      const sessions = deps.pulse
        .listSessionsByAddress(address)
        .filter((session) => seen(session.workspace))
      if (entries.length === 0 && sessions.length === 0) {
        throw new Error(`No thread ${address} in this chat's room.`)
      }
      return { address, entries, sessions }
    },

    send: createHqSend(deps, addressFor),

    async lead(caller, plan) {
      if (!deps.leadOf) {
        throw new Error('Finding the Lead is not available on this host.')
      }
      const scope = await deps.scope(caller)
      return deps.leadOf({ sessionId: scope.sessionId, ...(plan ? { plan } : {}) })
    },

    async settle(caller, input) {
      if (!deps.enabled()) {
        throw new Error(JOURNAL_OFF)
      }
      const scope = await deps.scope(caller)
      const entry = deps.pulse.getEntry(input.id)
      if (!entry || !visible(scope, entry.workspace)) {
        throw new Error(`No journal entry ${input.id} in this chat's room.`)
      }
      if (input.commit && !COMMIT.test(input.commit)) {
        throw new Error(`--commit takes a commit sha, got "${input.commit}"`)
      }
      if (input.status === 'dropped' && !input.why?.trim()) {
        throw new Error('--dropped needs --why: one line on why it needs no fix')
      }
      // Custom build (hq-fix-now-all): a minor finding is noted done by its source; once «Fix now»
      // handed it to a chat, that chat still closes it with its verdict — once.
      const handedMinor =
        entry.kind === HQ_JOURNAL_KIND.reviewFinding &&
        entry.address !== null &&
        !deps.pulse
          .list({
            kind: HQ_ROUTING_KIND.settled,
            address: entry.address,
            limit: HQ_JOURNAL_MAX_LIMIT
          })
          .some((row) => row.refId === entry.id)
      if (entry.status !== 'open' && !handedMinor) {
        return { settled: false, entryId: entry.id, status: input.status }
      }
      if (!entry.dedupeKey) {
        throw new Error(`${entry.id} is closed by its own source, not by a chat.`)
      }
      const address =
        entry.address ??
        (scope.sessionId ? (deps.pulse.getSession(scope.sessionId)?.address ?? null) : null)
      const outcome = input.status === 'done' ? 'Fixed' : 'No fix needed'
      deps.pulse.record([
        journalEntryAsInput(entry, { status: input.status }),
        {
          workspace: entry.workspace,
          kind: HQ_ROUTING_KIND.settled,
          at: deps.now(),
          project: entry.project,
          address,
          sessionId: scope.sessionId,
          personId: null,
          title: hqJournalTitle(
            `${outcome}: ${entry.title}${input.commit ? ` (${input.commit.slice(0, 10)})` : ''}`
          ),
          body: input.why?.trim() || null,
          needs: 'nobody',
          status: 'done',
          replyTo: entry.id,
          refKind: 'journal',
          refId: entry.id,
          links: input.commit ? [{ kind: 'commit', id: input.commit }] : [],
          source: SETTLE_SOURCE,
          dedupeKey: `${HQ_ROUTING_KIND.settled}:${entry.id}`
        }
      ])
      return { settled: true, entryId: entry.id, status: input.status }
    },

    handoff: (fromSessionId, toSessionId) => hqHandOff(deps, fromSessionId, toSessionId)
  }
}

let provided: HqThreads | null = null

export function provideHqThreads(threads: HqThreads | null): void {
  provided = threads
}

export function getHqThreads(): HqThreads | null {
  return provided
}
