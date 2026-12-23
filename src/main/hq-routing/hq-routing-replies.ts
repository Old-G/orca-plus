// Custom build (hq-plus-person-replies): carries out `person.reply` in HQ/routing.yaml. A person's
// answer that is clear, complete, said by the person asked where the question was asked goes to the
// live chat that asked; anything else — a closed chat included — stays the owner's card, saying why. Each decision is a journal row, so it is made once and can be looked back on.
/* eslint-disable max-lines -- Why: one routing service over the rule, the owner-talk sort and the bell hold; split when it next grows */
import { HQ_GITLAB_AUTHOR_ID } from '../../shared/hq-mr-watch'
import {
  HQ_JOURNAL_MAX_LIMIT,
  hqJournalTitle,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import {
  HQ_REPLY_CARD_REASON,
  hqReplyAnswered,
  hqReplyCardNote,
  hqReplyOwnerText,
  hqReplyPrechecks,
  hqReplyVerdictPrompt,
  hqReplyVerdictReasons,
  parseHqReplyVerdict,
  type HqReplyAskedPerson,
  type HqReplyCardReason,
  type HqReplyRouteAction,
  type HqReplyRule
} from '../../shared/hq-reply-routing'
import { hqReplyGitLabDone, hqReplyGitLabFact } from '../../shared/hq-reply-gitlab'
import { hqReplyOwnerTalkPrompt, parseHqReplyOwnerTalk } from '../../shared/hq-reply-owner-talk'
import { HQ_ROUTING_KIND, HQ_ROUTING_SOURCE } from '../../shared/hq-routing'
import type { HqWaitingReplyPassResult } from '../../shared/hq-waiting-reply-bell'
import { hqWaitingReplyPrompt } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'
import { journalEntryAsInput } from '../hq-journal/hq-journal-adapters'
import type { HqClosedAskerDelivery } from '../hq-today/hq-reply-forward'
import type { HqJournalPulse } from '../hq-journal/hq-journal-collect'

/** An answer still being judged stays out of the bell this long, so it does not pop and vanish. */
export const HQ_REPLY_HOLD_MS = 3 * 60_000
// Why: a model that does not answer is asked again a few minutes later, this many times, then it is a card.
const UNREAD_TRIES = 3
const UNREAD_RETRY_MS = 5 * 60_000
const REF_KIND = 'waiting-reply'
const OWNER_TALK_NOTE = 'Your move in Slack: this answers you, not the chat'
/** T14c: what the closed chat's answer came to, by the step of the one delivery order that took it. */
const WAKE_NOTE: Record<HqClosedAskerDelivery['how'], string> = {
  woken: 'the closed chat was brought back',
  'to-lead': 'the asking chat is closed; its open Lead took the answer',
  replaced: 'the asking chat is closed; a new chat from its handoff took the answer'
}

export type HqReplyRoutingDeps = {
  /** Every waiting on someone else, open or not. */
  listWaitings: () => PulseWaiting[]
  /** The same with the answers held for review, which `listWaitings` may leave out. */
  everyWaiting?: () => PulseWaiting[]
  /** The router mode leaves this answer on its card for the owner: no rule, no «thanks» settles it. */
  byHand?: (waiting: PulseWaiting) => boolean
  /** The small model's text; null when it could not be asked. */
  judge: (prompt: string) => Promise<string | null>
  /** The owner's own «Pass to chat», with the rule's framing. */
  pass: (
    waitingId: string,
    replyTs: string,
    prompt: (waiting: PulseWaiting) => string
  ) => Promise<HqWaitingReplyPassResult>
  /** Custom build (hq-reply-owner-talk, owner 09.11): the answer handled with no card — a thanks. */
  /** `delivered` (router v3 T2b): a chat did get the answer (woken with it); else none has it. `to`: the
   *  chat that took it when not the asker (T14c: its Lead, the project's chat, a new chat). */
  skip: (waitingId: string, replyTs: string, delivered?: boolean, to?: string) => void
  /** The asking chat's thread, if it has one. */
  address: (sessionId: string) => string | null
  /** The person asked, by their Slack / ClickUp user ids. */
  asked: (personId: string) => HqReplyAskedPerson | null
  roomOf: (project: string | null) => Promise<string>
  personName: (personId: string) => string | null
  pulse: Pick<HqJournalPulse, 'list' | 'record'>
  now: () => number
  log: (message: string) => void
  /** An answer's hold ended — sorted for the chat, or out of time: the bell reads its waitings again. */
  changed?: () => void
  /**
   * Custom build (pulse-wake, C2; T14c): a `--wake` waiting whose chat is closed — the one delivery order
   * (deliverToClosedAsker: its open Lead, the chat reopened, a new chat last); where
   * the answer went, or null. Never a chat started any other way.
   */
  wake?: (waiting: PulseWaiting, prompt: string) => Promise<HqClosedAskerDelivery | null>
}

export type HqReplyRouteOptions = { dryRun: boolean; since?: number }

export type HqReplyRouting = {
  /** T18: closes the owner's lines whose answer is handled or whose question closed; asks no model. */
  settle: () => void
  route: (rule: HqReplyRule | null, options: HqReplyRouteOptions) => Promise<HqReplyRouteAction[]>
  /** For the bell: hold an answer still being judged; else why it waits for the owner. */
  note: (waiting: PulseWaiting) => { hold: boolean; why: string | null }
}

function key(waiting: Pick<PulseWaiting, 'id' | 'replyTs'>): string {
  return `${waiting.id}:${waiting.replyTs ?? ''}`
}

function decidedKey(waiting: Pick<PulseWaiting, 'id' | 'replyTs'>): string {
  return `routing:reply:${key(waiting)}`
}

function pendingAnswer(waiting: PulseWaiting): boolean {
  return (
    waiting.direction === 'on-them' &&
    waiting.status === 'open' &&
    waiting.repliedAt !== null &&
    waiting.replyDeliveredAt === null &&
    Boolean(waiting.replyTs) &&
    Boolean(waiting.reply)
  )
}

/** Custom build (pulse-wake, C2): a `--wake` waiting asked for its answer back, rule or no rule. */
const WAKE_RULE: HqReplyRule = { do: 'send_to_asking_session', since: null }

export function createHqReplyRouting(deps: HqReplyRoutingDeps): HqReplyRouting {
  const unread = new Map<string, { tries: number; at: number }>()
  /** Custom build (pulse-wake, C2): `--wake` waitings whose chat is being brought back now, by id. */
  const waking = new Set<string>()
  /** Custom build (hq-reply-owner-talk): who acts on each answer, as the model said, by key. */
  const talk = new Map<string, 'owner' | 'chat' | 'noise'>()
  const unreadTalk = new Map<string, { tries: number; at: number }>()
  /** Custom build (hq-reply-owner-talk): answers already sorted with the rule off, by key. */
  const sorted = new Map<string, 'owner' | 'chat' | 'noise'>()
  /** Card notes by decision key, from this run and the journal. */
  const notes = new Map<string, string>()
  let activeRule = false

  const byHand = (waiting: PulseWaiting): boolean => deps.byHand?.(waiting) ?? false

  const decided = (): Map<string, HqJournalEntry> => {
    const rows = deps.pulse.list({
      kind: HQ_ROUTING_KIND.action,
      source: HQ_ROUTING_SOURCE,
      since: deps.now() - 14 * 24 * 60 * 60_000,
      limit: HQ_JOURNAL_MAX_LIMIT
    })
    return new Map(
      rows.flatMap((row) =>
        row.refKind === REF_KIND && row.dedupeKey ? [[row.dedupeKey, row] as const] : []
      )
    )
  }

  const author = (waiting: PulseWaiting): string =>
    waiting.replyAuthor ??
    (waiting.personId ? deps.personName(waiting.personId) : null) ??
    'Someone'

  const action = (
    waiting: PulseWaiting,
    kind: HqReplyRouteAction['kind'],
    fields: Partial<HqReplyRouteAction>
  ): HqReplyRouteAction => ({
    kind,
    waitingId: waiting.id,
    replyTs: waiting.replyTs ?? '',
    author: author(waiting),
    question: waiting.title,
    project: waiting.project,
    sessionId: waiting.agentSessionId,
    address: waiting.agentSessionId ? deps.address(waiting.agentSessionId) : null,
    reasons: [],
    answered: null,
    note: null,
    ...fields
  })

  const judge = async (
    waiting: PulseWaiting,
    all: readonly PulseWaiting[]
  ): Promise<{ reasons: HqReplyCardReason[]; answered: string | null } | null> => {
    const reasons = hqReplyPrechecks(
      waiting,
      all,
      waiting.personId ? deps.asked(waiting.personId) : null
    )
    // Why: a card already for certain needs no model; the owner reads the answer anyway.
    if (reasons.length > 0) {
      return { reasons, answered: null }
    }
    const failed = unread.get(key(waiting))
    if (failed && deps.now() - failed.at < UNREAD_RETRY_MS) {
      return null
    }
    // Why (Codex 25.11): GitLab's notice says the MR is merged, not that the waiting asked nothing
    // else; the model reads only GitLab's fact against the question, and only whether it settles it all.
    const gitlab = hqReplyGitLabDone(waiting)
    const read = gitlab ? { ...waiting, reply: hqReplyGitLabFact(waiting.reply) } : waiting
    const verdict = parseHqReplyVerdict((await deps.judge(hqReplyVerdictPrompt(read))) ?? '')
    if (!verdict) {
      const tries = (failed?.tries ?? 0) + 1
      unread.set(key(waiting), { tries, at: deps.now() })
      return tries >= UNREAD_TRIES
        ? { reasons: [HQ_REPLY_CARD_REASON.unread], answered: null }
        : null
    }
    const said = hqReplyVerdictReasons(verdict)
    return {
      reasons: gitlab
        ? said.filter(
            (reason) =>
              reason === HQ_REPLY_CARD_REASON.notAnswer || reason === HQ_REPLY_CARD_REASON.partial
          )
        : said,
      answered: hqReplyAnswered(verdict)
    }
  }

  const record = async (
    waiting: PulseWaiting,
    done: HqReplyRouteAction,
    title: string,
    open: boolean
  ): Promise<void> => {
    const row: HqJournalInput = {
      workspace: await deps.roomOf(waiting.project),
      kind: HQ_ROUTING_KIND.action,
      project: waiting.project,
      address: done.address,
      sessionId: done.sessionId,
      personId: waiting.personId,
      title: hqJournalTitle(title),
      body: [done.note, `Answer to: ${waiting.title}`].filter(Boolean).join('\n\n'),
      needs: open ? 'owner:decide' : 'nobody',
      status: open ? 'open' : 'done',
      replyTo: null,
      refKind: REF_KIND,
      refId: waiting.id,
      source: HQ_ROUTING_SOURCE,
      dedupeKey: decidedKey(waiting)
    }
    deps.pulse.record([row])
  }

  const passPrompt = (waiting: PulseWaiting): string =>
    hqWaitingReplyPrompt(
      hqReplyGitLabDone(waiting)
        ? { ...waiting, reply: hqReplyGitLabFact(waiting.reply) }
        : waiting,
      { byRule: true }
    )

  const carryOut = async (waiting: PulseWaiting): Promise<HqReplyRouteAction> => {
    const replyTs = waiting.replyTs ?? ''
    const passed = await deps.pass(waiting.id, replyTs, passPrompt)
    const who = author(waiting)
    if (passed.ok) {
      const done = action(
        waiting,
        'pass',
        passed.deliveredTo
          ? { sessionId: passed.deliveredTo, address: deps.address(passed.deliveredTo) }
          : {}
      )
      await record(
        waiting,
        done,
        `${who}'s answer passed to ${done.address ?? 'the asking chat'} by rule`,
        false
      )
      return done
    }
    if (passed.reason === 'gone') {
      return action(waiting, 'wait', { note: 'already handled by the owner' })
    }
    // Custom build (pulse-wake, C2): the chat closed on purpose to wait — the answer brings it back.
    // Why: a second run (the CLI's) must not wake the same chat again while the first is still at it.
    if (passed.reason === 'chat-closed' && waiting.wake && waking.has(waiting.id)) {
      return action(waiting, 'wait', { note: 'its chat is being woken' })
    }
    // Router v3 T3: the successor Pass resolved, not the Lead that handed its work on.
    const live =
      (passed.reason === 'chat-closed' ? passed.liveSessionId : undefined) ?? waiting.agentSessionId
    const woke =
      passed.reason === 'chat-closed' && waiting.wake && deps.wake
        ? await (async () => {
            waking.add(waiting.id)
            try {
              return (
                (await deps.wake?.(
                  { ...waiting, agentSessionId: live },
                  passed.prompt ?? passPrompt(waiting)
                )) ?? null
              )
            } catch (error: unknown) {
              deps.log(
                `replies: waking the chat of ${waiting.id} failed: ${error instanceof Error ? error.message : String(error)}`
              )
              return null
            } finally {
              waking.delete(waiting.id)
            }
          })()
        : null
    if (woke) {
      // Why: `skip` is the same mark as a delivered answer; the chat that took it has it now.
      deps.skip(waiting.id, replyTs, true, woke.to === waiting.agentSessionId ? undefined : woke.to)
      const done = action(waiting, 'pass', {
        note: WAKE_NOTE[woke.how],
        sessionId: woke.to,
        address: deps.address(woke.to)
      })
      await record(
        waiting,
        done,
        `${who}'s answer ${woke.how === 'woken' ? 'woke' : 'went to'} ${done.address ?? 'the asking chat'} (--wake)`,
        false
      )
      return done
    }
    if (byHand(waiting)) {
      return action(waiting, 'wait', { note: 'the router mode leaves it to the owner' })
    }
    // Why: an unreviewed answer may only resume the live chat that asked, never start a new one.
    const reasons = [HQ_REPLY_CARD_REASON.chatClosed]
    const note = hqReplyCardNote(reasons, null)
    notes.set(decidedKey(waiting), note)
    const card = action(waiting, 'card', { reasons, note })
    await record(
      waiting,
      card,
      `${who}'s answer waits for the owner: the asking chat is closed`,
      true
    )
    return card
  }

  /** A card the owner has since passed or skipped, or whose question closed, is nobody's move any more. */
  const settleHandled = (): void => {
    // Why no time window: a line outlives any window while it is open.
    const open = deps.pulse
      .list({
        kind: HQ_ROUTING_KIND.action,
        source: HQ_ROUTING_SOURCE,
        status: 'open',
        limit: HQ_JOURNAL_MAX_LIMIT
      })
      .filter((row) => row.refKind === REF_KIND && row.dedupeKey)
    if (open.length === 0) {
      return
    }
    const all = (deps.everyWaiting ?? deps.listWaitings)()
    const pending = new Map(all.filter(pendingAnswer).map((w) => [w.id, decidedKey(w)]))
    const lines = new Set(open.map((row) => row.dedupeKey))
    // Why: a newer answer takes the line over only once it has a line of its own.
    const handled = open.filter((row) => {
      const key = pending.get(row.refId ?? '')
      return !key || (key !== row.dedupeKey && lines.has(key))
    })
    if (handled.length > 0) {
      deps.pulse.record(handled.map((row) => journalEntryAsInput(row, { status: 'done' })))
    }
  }

  /**
   * Custom build (hq-reply-owner-talk): who acts on an answer — the asking chat, the owner in Slack, or
   * nobody (a thanks). Asked once per answer; null while the model has not answered and may be asked again.
   */
  const talkOf = async (waiting: PulseWaiting): Promise<'owner' | 'chat' | 'noise' | null> => {
    const id = key(waiting)
    const known = talk.get(id)
    if (known) {
      return known
    }
    // Why: GitLab's word that the MR is merged is always the chat's to act on.
    if (waiting.replyAuthorId === HQ_GITLAB_AUTHOR_ID) {
      talk.set(id, 'chat')
      return 'chat'
    }
    const failed = unreadTalk.get(id)
    if (failed && deps.now() - failed.at < UNREAD_RETRY_MS) {
      return null
    }
    const owner = parseHqReplyOwnerTalk(
      (await deps.judge(hqReplyOwnerTalkPrompt(waiting)).catch(() => null)) ?? ''
    )
    if (owner === null) {
      const tries = (failed?.tries ?? 0) + 1
      unreadTalk.set(id, { tries, at: deps.now() })
      if (tries < UNREAD_TRIES) {
        return null
      }
    }
    talk.set(id, owner ?? 'chat')
    return owner ?? 'chat'
  }

  /** The owner's own talk keeps its card as his move in Slack; a thanks is handled with none. */
  const settleTalk = async (
    waiting: PulseWaiting,
    owner: 'owner' | 'noise'
  ): Promise<HqReplyRouteAction> => {
    if (owner === 'noise') {
      // Why (owner 09.11): «спасибо, всё супер» made a card to pass on to the chat — thanks, praise
      // and small talk are nobody's work. The waiting stays open for a real answer.
      deps.skip(waiting.id, waiting.replyTs ?? '')
      const done = action(waiting, 'wait', { note: 'thanks or small talk, no card' })
      await record(waiting, done, `${done.author}: thanks or small talk — no card`, false)
      return done
    }
    // Why (owner 04.11): settled quietly, 76 answers since 28.10 reached nobody — a colleague's «merged,
    // testing now» among them. The card stays, marked as his move in Slack, until he clears it.
    const note = OWNER_TALK_NOTE
    notes.set(decidedKey(waiting), note)
    const done = action(waiting, 'wait', { note })
    await record(waiting, done, `${done.author} answered — yours to reply in Slack`, false)
    return done
  }

  /**
   * Custom build (hq-reply-owner-talk): with the rule off, each new answer is asked once whether the
   * asking chat or the owner acts on it; the owner's own talk keeps its card, marked as his move in Slack.
   */
  const sortOwnerTalk = async (): Promise<HqReplyRouteAction[]> => {
    const actions: HqReplyRouteAction[] = []
    // Why: a verdict for the chat writes nothing to pulse, so the bell would keep the answer hidden
    // until its next 30-minute look; the owner's and noise verdicts write a journal row instead.
    let released = false
    // Why: a `--wake` waiting is routed as if the rule passed answers on (C2), not sorted here.
    for (const waiting of deps
      .listWaitings()
      .filter((entry) => pendingAnswer(entry) && !entry.wake && !byHand(entry))) {
      const id = key(waiting)
      if (sorted.has(id)) {
        continue
      }
      // Why (Codex 25.11): after a restart the journal already says it is the owner's move; not asked again.
      if (notes.get(decidedKey(waiting)) === OWNER_TALK_NOTE) {
        sorted.set(id, 'owner')
        continue
      }
      const owner = await talkOf(waiting)
      // Why asked again: the owner may have pressed Manual while the model read.
      if (owner === null || byHand(waiting)) {
        continue
      }
      sorted.set(id, owner)
      if (owner === 'chat') {
        released = true
        continue
      }
      actions.push(await settleTalk(waiting, owner))
    }
    if (released) {
      deps.changed?.()
    }
    return actions
  }

  /** One wake-up per held answer, when its hold runs out. */
  const expiries = new Set<string>()
  const refreshAt = (id: string, at: number): void => {
    if (!deps.changed || expiries.has(id)) {
      return
    }
    expiries.add(id)
    const timer = setTimeout(
      () => {
        expiries.delete(id)
        deps.changed?.()
      },
      Math.max(0, at - deps.now()) + 1_000
    )
    timer.unref?.()
  }

  const routeAnswers = async (
    rule: HqReplyRule | null,
    options: HqReplyRouteOptions,
    rows: Map<string, HqJournalEntry>,
    only: (waiting: PulseWaiting) => boolean
  ): Promise<HqReplyRouteAction[]> => {
    const passes = rule?.do === 'send_to_asking_session'
    const all = deps.listWaitings()
    if (!options.dryRun) {
      settleHandled()
    }
    const since = options.since ?? rule?.since ?? null
    // Why: answers are judged in the order they came; the store lists newest first.
    const candidates = all
      .toReversed()
      .filter(only)
      .filter((waiting) =>
        options.dryRun && options.since !== undefined
          ? waiting.direction === 'on-them' && waiting.repliedAt !== null && waiting.reply
          : pendingAnswer(waiting) && !rows.has(decidedKey(waiting)) && !byHand(waiting)
      )
      .sort((a, b) => (a.repliedAt ?? 0) - (b.repliedAt ?? 0))
    const actions: HqReplyRouteAction[] = []
    for (const waiting of candidates) {
      if (since !== null && (waiting.repliedAt ?? 0) < since) {
        continue
      }
      // Custom build (hq-reply-auto, owner 25.11): with answers passing by themselves, a thanks and
      // the owner's own talk are still sorted out first, as with the rule off — neither is a card.
      // Why (Codex 25.11): money, production, a deadline, a question or instructions are a card by
      // the text alone; no model verdict may settle them first, nor keep them waiting on its retries.
      if (passes && !hqReplyOwnerText(waiting.reply)) {
        const owner = await talkOf(waiting)
        if (owner === null) {
          actions.push(
            action(waiting, 'wait', { note: 'the model did not answer; asked again later' })
          )
          continue
        }
        if (!options.dryRun && byHand(waiting)) {
          continue
        }
        if (owner !== 'chat') {
          actions.push(
            options.dryRun
              ? action(waiting, 'wait', {
                  note:
                    owner === 'noise' ? 'thanks or small talk, no card' : 'yours to reply in Slack'
                })
              : await settleTalk(waiting, owner)
          )
          continue
        }
      }
      const judged = await judge(waiting, all)
      if (!judged) {
        actions.push(
          action(waiting, 'wait', { note: 'the model did not answer; asked again later' })
        )
        continue
      }
      if (!options.dryRun && byHand(waiting)) {
        continue
      }
      const reasons: HqReplyCardReason[] =
        rule?.do === 'card' ? [HQ_REPLY_CARD_REASON.ruleCard, ...judged.reasons] : judged.reasons
      if (reasons.length > 0) {
        const note = hqReplyCardNote(reasons, judged.answered)
        const card = action(waiting, 'card', { reasons, answered: judged.answered, note })
        if (!options.dryRun && rule) {
          notes.set(decidedKey(waiting), note)
          await record(waiting, card, `${card.author}'s answer waits for the owner: ${note}`, true)
        }
        actions.push(card)
        continue
      }
      if (options.dryRun || !rule) {
        actions.push(action(waiting, 'pass', { answered: judged.answered }))
        continue
      }
      actions.push(
        await carryOut(waiting).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          deps.log(`replies: ${waiting.id} failed: ${message}`)
          return action(waiting, 'wait', { note: message })
        })
      )
    }
    return actions
  }

  return {
    settle() {
      try {
        settleHandled()
      } catch (error) {
        deps.log(`replies: closing answered lines failed: ${String(error)}`)
      }
    },

    async route(rule, options) {
      activeRule = rule?.do === 'send_to_asking_session'
      const rows = decided()
      for (const row of rows.values()) {
        const first = row.body?.split('\n')[0] ?? ''
        // Why (Codex 25.11): the owner's own talk is journaled done but its card stays; a restart must
        // not lose why it is his move in Slack.
        if (row.dedupeKey && (row.status === 'open' || first === OWNER_TALK_NOTE)) {
          notes.set(row.dedupeKey, first)
        }
      }
      // Why: with no rule the owner decides every answer the chat should act on; his own talk is sorted out.
      // Custom build (pulse-wake, C2): a chat that asked to be woken gets its answers as by the rule.
      if (!rule && !options.dryRun) {
        const talked = await sortOwnerTalk()
        return [
          ...talked,
          ...(await routeAnswers(WAKE_RULE, options, rows, (w) => w.wake === true))
        ]
      }
      return await routeAnswers(rule, options, rows, () => true)
    },

    note(waiting) {
      const known = notes.get(decidedKey(waiting))
      if (known) {
        return { hold: false, why: known }
      }
      if (byHand(waiting)) {
        return { hold: false, why: null }
      }
      const fresh = (waiting.repliedAt ?? 0) > deps.now() - HQ_REPLY_HOLD_MS
      // Why: with the rule off an answer waits only until it is sorted, so the owner's talk never pops.
      const hold = fresh && (activeRule || waiting.wake === true || !sorted.has(key(waiting)))
      if (hold) {
        refreshAt(key(waiting), (waiting.repliedAt ?? 0) + HQ_REPLY_HOLD_MS)
      }
      return { hold, why: null }
    }
  }
}

let provided: HqReplyRouting | null = null

export function provideHqReplyRouting(service: HqReplyRouting | null): void {
  provided = service
}

/** The running app's answer routing, for the bell. */
export function getHqReplyRouting(): HqReplyRouting | null {
  return provided
}
