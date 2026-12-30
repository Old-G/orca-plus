// Custom build (hq-plus-sessions): carries a dispatch decision out — the work goes to the thread's
// chat, to a new chat seeded from the last one, or into the queue — and notes it in the journal.
import { HQ_JOURNAL_KIND, hqJournalTitle } from '../../shared/hq-journal'
import type { HqDispatchDecision } from '../../shared/hq-sessions'
import type { HqCaller } from '../hq-journal/hq-journal-rooms'
import { hqNewChatPrompt } from './hq-session-prompts'
import { hqWorkKey, type HqSessionJournal, type HqSessionsDeps } from './hq-session-journal'
import { isHqNotDelivered } from '../hq-journal/hq-journal-send'
import { hqSubagentsHold } from './hq-live-subagents'

/** Custom build (hq-handoff-once, owner 27.11): threads a new chat is being opened on right now. */
const opening = new Set<string>()

export type HqDispatchDone = {
  decision: HqDispatchDecision
  sessionId: string | null
  entryId: string | null
}

/** A new chat on this thread is already opening; the caller queues the work for it instead. */
export class HqChatOpeningError extends Error {
  /** HX T1: why the new chat waits — the work is queued with it. */
  readonly why: string
  constructor(address: string, why = 'its new chat is still opening') {
    super(`A new chat on ${address} waits: ${why}.`)
    this.name = 'HqChatOpeningError'
    this.why = why
  }
}

/** A chat that will not take the work hands the thread to a new one. */
export async function carryOutHqDispatch(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  caller: HqCaller,
  decision: HqDispatchDecision,
  work: string,
  /** The chat that asked for the work; none when the owner did. */
  askedBy: string | null = caller.sessionId ?? null
): Promise<HqDispatchDone> {
  const project = decision.address.split('/')[0] ?? ''
  const workspace = await deps.roomOf(project)
  if (decision.kind === 'queue') {
    const dedupeKey = `${HQ_JOURNAL_KIND.sessionQueued}:${decision.address}:${hqWorkKey(work)}`
    deps.pulse.record([
      {
        ...journal.row({
          workspace,
          kind: HQ_JOURNAL_KIND.sessionQueued,
          project,
          address: decision.address,
          sessionId: null,
          title: hqJournalTitle(`Queued for ${decision.address}: ${decision.why}`),
          needs: `agent:${decision.address}`,
          status: 'open',
          refKind: 'session',
          refId: askedBy,
          dedupeKey
        }),
        body: work
      }
    ])
    return { decision, sessionId: null, entryId: journal.recorded(dedupeKey)?.id ?? null }
  }
  if (decision.kind === 'continue') {
    try {
      const sent = await deps.send(caller, { address: decision.address, text: work })
      const dedupeKey = `${HQ_JOURNAL_KIND.sessionContinue}:${sent.entry.id}`
      deps.pulse.record([
        journal.row({
          workspace,
          kind: HQ_JOURNAL_KIND.sessionContinue,
          project,
          address: decision.address,
          sessionId: sent.sessionId,
          title: hqJournalTitle(`Continued ${decision.address} in its chat: ${decision.why}`),
          needs: 'nobody',
          status: 'done',
          refKind: 'entry',
          refId: sent.entry.id,
          dedupeKey
        })
      ])
      return {
        decision,
        sessionId: sent.sessionId,
        entryId: journal.recorded(dedupeKey)?.id ?? null
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // Custom build (hq-handoff-once): a send that failed after the chat took the message (its record,
      // a reopen that answered late) must not open a second chat with the same work.
      if (!isHqNotDelivered(error)) {
        throw error
      }
      deps.log(`dispatch: ${decision.address} could not continue (${message}); opening a new chat`)
      decision = {
        kind: 'new',
        address: decision.address,
        project,
        seedFrom: decision.sessionId,
        why: `its chat did not take the work: ${message}`
      }
    }
  }
  // Custom build (hq-handoff-once): one thread, one new chat at a time — a sweep and an `orca hq
  // dispatch` on the same thread would each open one.
  if (opening.has(decision.address)) {
    throw new HqChatOpeningError(decision.address)
  }
  opening.add(decision.address)
  try {
    return await openHqChat(deps, journal, decision, work, workspace, project, askedBy)
  } finally {
    opening.delete(decision.address)
  }
}

async function openHqChat(
  deps: HqSessionsDeps,
  journal: HqSessionJournal,
  decision: Extract<HqDispatchDecision, { kind: 'new' }>,
  work: string,
  workspace: string,
  project: string,
  askedBy: string | null
): Promise<HqDispatchDone> {
  const seed = decision.seedFrom ? deps.pulse.getSession(decision.seedFrom) : null
  // HX T1 (Codex r1): no new chat on the thread while the old one's subagents run — their results land there.
  const held = decision.seedFrom ? (deps.subagentsHold ?? hqSubagentsHold)(decision.seedFrom) : null
  if (held) {
    // Codex r2: queued like a chat still opening, so the sweep retries once they finish.
    throw new HqChatOpeningError(decision.address, `the old chat's ${held}`)
  }
  const target = await deps.workspaceFor(project, seed?.worktreeId ?? null)
  if (!target) {
    throw new Error(`Project ${project} is not open in Orca+.`)
  }
  const launched = await deps.launch(target.worktreeId)
  if (!launched.ok) {
    throw new Error(launched.error)
  }
  // Custom build (hq-chat-roles): the thread is the chat's before its first turn, so the sessions
  // sweep does not give the open, unaddressed chat a fresh `-2` address meanwhile.
  const at = deps.now()
  deps.pulse.noteSessions([
    {
      sessionId: launched.sessionId,
      address: decision.address,
      agent: 'claude',
      worktreeId: launched.worktreeId,
      workspace,
      project,
      state: 'working',
      contextPct: null,
      parentSessionId: decision.seedFrom,
      taskRef: null,
      at
    }
  ])
  // Why (TR1): with no chat before it, only this link says an agent, not the owner, started the chat.
  if (askedBy && !decision.seedFrom) {
    deps.pulse.linkChat?.({
      sessionId: launched.sessionId,
      parentSessionId: askedBy,
      via: 'launch',
      at
    })
  }
  // Once delivery starts, an exception is not proof that the agent missed the turn.
  let sending = false
  try {
    if (!(await deps.limit(launched.sessionId))) {
      throw new Error('The new chat could not be switched to Full access, so no work went in.')
    }
    const task = decision.address.split('/')[1] ?? decision.address
    await deps.nameChat(launched.sessionId, task)
    const prompt = hqNewChatPrompt({
      address: decision.address,
      project,
      lastReport: decision.seedFrom ? journal.lastReport(decision.seedFrom) : null,
      work
    })
    const current = deps.pulse.getSession(launched.sessionId)
    if (
      !current ||
      current.address !== decision.address ||
      current.workspace !== workspace ||
      current.worktreeId !== launched.worktreeId ||
      current.state === 'closed'
    ) {
      throw new Error('The new chat changed before it could take the work.')
    }
    sending = true
    if (!(await deps.deliver(launched.sessionId, prompt))) {
      sending = false
      throw new Error('The new chat did not take the work.')
    }
  } catch (error) {
    if (!sending) {
      deps.pulse.releaseAddress(launched.sessionId, decision.address, deps.now())
    }
    throw error
  }
  const dedupeKey = `${HQ_JOURNAL_KIND.sessionOpen}:${launched.sessionId}`
  deps.pulse.record([
    journal.row({
      workspace,
      kind: HQ_JOURNAL_KIND.sessionOpen,
      project,
      address: decision.address,
      sessionId: launched.sessionId,
      title: hqJournalTitle(
        `Opened a chat on ${decision.address} in ${target.name}: ${decision.why}`
      ),
      needs: 'nobody',
      status: 'done',
      refKind: decision.seedFrom ? 'session' : null,
      refId: decision.seedFrom,
      dedupeKey
    })
  ])
  return {
    decision,
    sessionId: launched.sessionId,
    entryId: journal.recorded(dedupeKey)?.id ?? null
  }
}
