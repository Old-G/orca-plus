import type { OgeTx } from '../../store/oge-tx'
import {
  guessLeadByName,
  isOpenChat,
  leadOfChat,
  liveChatOfWork,
  type LiveChat
} from '../works/live-chat'
import { chainOf, continuedBy } from '../works/work-chain'
import { isOwnWork } from '../works/work-of-chat'
import {
  aboutNamed,
  inChannel,
  inLinked,
  inThread,
  makersOfMrs,
  questionOf,
  roomsOfChannel,
  roomsOfWork,
  sentHere,
  type Question,
  type Trace,
  type TraceKind
} from './address-traces'

/** `exact`: a record names it. `hint`: a guess to show and no more. `sort`: nobody known, a person sorts it out. */
export type AddressTrust = 'exact' | 'hint' | 'sort'

export type Address = {
  trust: AddressTrust
  chat: string | null
  work: string | null
  /** The trace it was found by and its record; with `sort`, the trace that led to nobody, if any. */
  trace: TraceKind | null
  record: string | null
  /** From the chat of the record to the live one. */
  via: LiveChat['via'] | null
  /** The moment it is the answer for. */
  at: number
  /** Nothing here ever goes out by itself: the owner presses Send. */
  askFirst: true
}

const MINUTE_MS = 60_000
/** A send and the wait it opens are two records of one word. */
const ONE_WORD_MS = 2 * MINUTE_MS
const FRESH_QUESTION_MS = 30 * MINUTE_MS

type Found = { trace: Trace; live: LiveChat; sure: boolean }
type Followed = { found: Found | null; dead: Trace | null }

const workOf = (trace: Trace): string => trace.work ?? `chat:${trace.chat}`

/** The works a trace may speak for: the one it was written for and the own one of the chat that wrote it. */
const worksOf = (tx: OgeTx, trace: Trace): string[] => [
  workOf(trace),
  String(tx.all('SELECT work_id FROM works_chat WHERE chat = ?', trace.chat)[0]?.work_id ?? '')
]

/** The chat it was written for is the writer's own conversation or its lead: Orca+ files a send so by itself. */
function ofOneLine(tx: OgeTx, { chat, writtenFor }: Pick<Trace, 'chat' | 'writtenFor'>): boolean {
  const lead = leadOfChat(tx, chat)
  return (
    !writtenFor ||
    chainOf(tx, chat).includes(writtenFor) ||
    (lead !== null && chainOf(tx, lead).includes(writtenFor))
  )
}

/** Who wrote here goes first; the chat it wrote for is next, by what that one handed on.
 *  Not sure: the record is for one work or chat, and the chat named by it is now of another. */
function foundBy(tx: OgeTx, trace: Trace): Found | null {
  const [meant, own] = worksOf(tx, trace)
  const oneWork = meant === own || (!trace.writtenFor && isOwnWork(meant!))
  if (isOpenChat(tx, tx.get('chat', trace.chat))) {
    return {
      trace,
      live: { chat: trace.chat, via: 'same' },
      sure: oneWork && ofOneLine(tx, trace)
    }
  }
  const chosen = trace.writtenFor && liveChatOfWork(tx, workOf(trace), { chat: trace.writtenFor })
  if (chosen) {
    return { trace, live: chosen, sure: oneWork }
  }
  const live = liveChatOfWork(tx, workOf(trace), { chat: trace.chat })
  return live && { trace, live, sure: oneWork && ofOneLine(tx, trace) }
}

/** The newest trace whose work still has a live chat. */
function follow(
  tx: OgeTx,
  traces: readonly Trace[],
  may: (trace: Trace, live: LiveChat) => boolean = () => true
): Followed {
  let dead: Trace | null = null
  for (const trace of traces) {
    // Why stop: the talk here moved on to another work, and that one has nobody now.
    if (dead && !worksOf(tx, trace).some((work) => worksOf(tx, dead!).includes(work))) {
      break
    }
    const found = foundBy(tx, trace)
    if (found && may(trace, found.live)) {
      return { found, dead }
    }
    dead ??= trace
    if (trace.choice) {
      break // the owner took this thread away from whoever was here before
    }
  }
  return { found: null, dead }
}

type Step = Followed & { agreed: boolean }

/** Several threads or tasks in one message: each is followed alone, and one word against another is no agreement. */
function followEach(
  tx: OgeTx,
  subjects: readonly Trace[][],
  may?: (trace: Trace, live: LiveChat) => boolean
): Step {
  const known = subjects.filter((traces) => traces.length > 0).map((one) => follow(tx, one, may))
  const found = known.flatMap((one) => one.found ?? []).sort((a, b) => b.trace.at - a.trace.at)
  return {
    found: found[0] ?? null,
    dead: known.find((one) => one.dead)?.dead ?? null,
    agreed: found.length === known.length && new Set(found.map(({ live }) => live.chat)).size <= 1
  }
}

/** The last send in a DM speaks for the talk only when every send of those days leads to one chat of one work. */
function followSent(tx: OgeTx, sent: readonly Trace[]): Step {
  const ends = new Set(sent.map((trace) => foundBy(tx, trace)?.live.chat).filter(Boolean))
  return {
    ...follow(tx, sent),
    agreed: ends.size === 1 && new Set(sent.map(workOf)).size === 1
  }
}

/** A chat no record of this very place points at must be of this room; one of the HQ folder, by its work.
 *  `unknown`: may it be one whose room no record tells? Never one of another room. */
function ofThisRoom(
  tx: OgeTx,
  question: Question,
  unknown = false
): (trace: Trace, live: LiveChat) => boolean {
  const here = roomsOfChannel(tx, question.key)
  return (trace, live) => {
    const room = String(
      tx.all('SELECT room FROM works_origin WHERE chat = ?', live.chat)[0]?.room ?? ''
    )
    const rooms = room && !room.startsWith('_') ? [room] : [...roomsOfWork(tx, workOf(trace))]
    return (unknown || rooms.length > 0) && rooms.every((one) => here.has(one))
  }
}

type Answer = Omit<Address, 'at'>

const answer = (trust: AddressTrust, { trace, live }: Pick<Found, 'trace' | 'live'>): Answer => ({
  trust,
  chat: live.chat,
  work: workOf(trace),
  trace: trace.kind,
  record: trace.record,
  via: live.via,
  askFirst: true
})

const toSort = (dead: Trace | null): Answer => ({
  trust: 'sort',
  chat: null,
  work: dead && workOf(dead),
  trace: dead?.kind ?? null,
  record: dead?.record ?? null,
  via: null,
  askFirst: true
})

/** A name made of a robot's opening words or of a link: it says nothing about the subject. */
const NO_SUBJECT =
  /(?:^|\/)(?:(?:sub-?)?lead-)?(?:(?:orca-)?the-user-sent-you-|continue-from-|https?-|codex-fix-\d)/

/** A lead whose name is like that of the chat or the lead the record ends at. */
function guess(tx: OgeTx, dead: Trace): Answer | null {
  for (const chat of [dead.writtenFor, dead.chat, leadOfChat(tx, dead.chat)]) {
    const address = chat && tx.get('chat', chat)?.address
    const alike =
      address && !NO_SUBJECT.test(String(address)) ? guessLeadByName(tx, String(address)) : null
    if (alike) {
      return answer('hint', {
        trace: { ...dead, kind: 'name' },
        live: { chat: alike, via: 'work-lead' }
      })
    }
  }
  return null
}

type Hint = Pick<Found, 'trace' | 'live'>

/** The owner chose a chat for this thread and a chat of another line wrote here since: his word stands. */
function chosenOverStranger(tx: OgeTx, thread: readonly Trace[]): Hint | null {
  const at = thread.findIndex((trace) => trace.choice)
  const live = at > 0 ? foundBy(tx, thread[at]!)?.live : null
  if (!live || (live.via !== 'same' && live.via !== 'successor')) {
    return null
  }
  const ofChosen = ({ chat }: Trace): boolean =>
    [thread[at]!.chat, live.chat].some((one) => ofOneLine(tx, { chat, writtenFor: one }))
  return thread.slice(0, at).some(ofChosen) ? null : { trace: thread[at]!, live }
}

/** The last word here is a fresh question nobody answered, and its chat is closed with nobody after it:
 *  the answer wakes that chat. One OGE itself finished stays closed. */
function askedBySleeper(tx: OgeTx, here: readonly Trace[], at: number): Hint | null {
  const chat = here[0]?.chat
  const trace = here.find(
    (one) => one.chat === chat && here[0]!.at - one.at < ONE_WORD_MS && isOpenWait(tx, one.record)
  )
  const row = chat && tx.get('chat', chat)
  return trace &&
    row &&
    trace.at <= at &&
    at - trace.at <= FRESH_QUESTION_MS &&
    row.closed_at !== null &&
    tx.all('SELECT 1 FROM works_over WHERE chat = ?', trace.chat).length === 0 &&
    continuedBy(tx, trace.chat).length === 0
    ? { trace, live: { chat: trace.chat, via: 'same' } }
    : null
}

const isOpenWait = (tx: OgeTx, id: string): boolean => tx.get('wait', id)?.resolved_at === null

/** A channel only one work ever wrote in is the channel of that work: its lead now, not who wrote last. */
function leadOfChannel(tx: OgeTx, question: Question): Hint | null {
  const traces = inChannel(tx, question)
  const works = new Set(traces.map(workOf))
  const live = works.size === 1 ? liveChatOfWork(tx, workOf(traces[0]!)) : null
  return live && { trace: traces[0]!, live }
}

/** The one chat behind the MR it was written on, else behind every MR it names, by who linked to each first in
 *  a report. No room is asked about its own MR: that record is of this very place. */
function makerOfMr(tx: OgeTx, question: Question): Hint | null {
  const named = ofThisRoom(tx, question, true)
  for (const text of [question.ownMr ?? '', question.text, question.around]) {
    const may = text === question.ownMr ? () => true : named
    const found = makersOfMrs(tx, text, question.at)
      .flatMap((trace) => foundBy(tx, trace) ?? [])
      .filter(({ trace, live }) => may(trace, live))
    if (new Set(found.map(({ live }) => live.chat)).size === 1) {
      return found[0]!
    }
  }
  return null
}

/** The thread is dead, and the talk in this DM went on past it. */
const sentSince = (tx: OgeTx, question: Question, thread: readonly Trace[]): Hint | null =>
  thread.length > 0
    ? follow(
        tx,
        sentHere(tx, question).filter(({ at }) => at > thread[0]!.at)
      ).found
    : null

/** The chat that carries on what this message is about, as of now. A record comes before any guess. */
export function findAddress(tx: OgeTx, messageId: string): Address {
  const question = questionOf(tx, messageId)
  return { ...(question ? findFor(tx, question) : toSort(null)), at: question?.at ?? tx.now() }
}

function findFor(tx: OgeTx, question: Question): Answer {
  const may = ofThisRoom(tx, question)
  const thread = inThread(tx, question)
  const sent = thread.length > 0 ? [] : sentHere(tx, question)
  const chosen = chosenOverStranger(tx, thread)
  if (chosen) {
    return answer('hint', chosen)
  }
  const steps: Step[] = [
    { ...follow(tx, thread), agreed: true },
    followEach(tx, inLinked(tx, question)),
    followEach(tx, aboutNamed(tx, question.text), may),
    followEach(tx, aboutNamed(tx, question.around), may),
    followSent(tx, sent)
  ]
  const known = steps.filter((step) => step.found)
  const first = known[0]?.found
  // Two records that lead to two chats: neither is certain. A send elsewhere in the DM is no such record.
  const certain =
    first?.sure &&
    !first.trace.otherId &&
    known.every(
      ({ found, agreed }) =>
        (found!.trace.kind === 'sent' && first.trace.kind !== 'sent') ||
        (agreed && found!.live.chat === first.live.chat)
    )
  if (certain) {
    return answer('exact', first)
  }
  const dead =
    steps.find((step) => step.dead)?.dead ??
    makersOfMrs(tx, question.ownMr ?? '', question.at)[0] ??
    null
  const hint =
    askedBySleeper(tx, thread.length > 0 ? thread : sent, question.at) ??
    first ??
    // Why not then: it names a thread, a task or an MR of ours, and that one has nobody now.
    (dead ? null : leadOfChannel(tx, question)) ??
    makerOfMr(tx, question) ??
    sentSince(tx, question, thread)
  if (hint) {
    return answer('hint', hint)
  }
  return (dead && guess(tx, dead)) ?? toSort(dead)
}
