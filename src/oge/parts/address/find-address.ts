import type { OgeTx } from '../../store/oge-tx'
import {
  guessLeadByName,
  isOpenChat,
  leadOfChat,
  liveChatOfWork,
  type LiveChat
} from '../works/live-chat'
import { chainOf } from '../works/work-chain'
import { isOwnWork } from '../works/work-of-chat'
import {
  aboutNamed,
  inLinked,
  inThread,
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
  /** Nothing here ever goes out by itself: the owner presses Send. */
  askFirst: true
}

type Found = { trace: Trace; live: LiveChat; sure: boolean }
type Followed = { found: Found | null; dead: Trace | null }

const workOf = (trace: Trace): string => trace.work ?? `chat:${trace.chat}`

/** The works a trace may speak for: the one it was written for and the own one of the chat that wrote it. */
const worksOf = (tx: OgeTx, trace: Trace): string[] => [
  workOf(trace),
  String(tx.all('SELECT work_id FROM works_chat WHERE chat = ?', trace.chat)[0]?.work_id ?? '')
]

/** The chat it was written for is the writer's own conversation or its lead: Orca+ files a send so by itself. */
function ofOneLine(tx: OgeTx, { chat, writtenFor }: Trace): boolean {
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

/** A chat no record of this very place points at must be of this room; one of the HQ folder, by its work. */
function ofThisRoom(tx: OgeTx, question: Question): (trace: Trace, live: LiveChat) => boolean {
  const here = roomsOfChannel(tx, question.key)
  return (trace, live) => {
    const room = String(
      tx.all('SELECT room FROM works_origin WHERE chat = ?', live.chat)[0]?.room ?? ''
    )
    const rooms = room && !room.startsWith('_') ? [room] : [...roomsOfWork(tx, workOf(trace))]
    return rooms.length > 0 && rooms.every((one) => here.has(one))
  }
}

const answer = (trust: AddressTrust, { trace, live }: Pick<Found, 'trace' | 'live'>): Address => ({
  trust,
  chat: live.chat,
  work: workOf(trace),
  trace: trace.kind,
  record: trace.record,
  via: live.via,
  askFirst: true
})

const toSort = (dead: Trace | null): Address => ({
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
function guess(tx: OgeTx, dead: Trace): Address | null {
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

/** The chat that carries on what this message is about, as of now. A record comes before any guess. */
export function findAddress(tx: OgeTx, messageId: string): Address {
  const question = questionOf(tx, messageId)
  if (!question) {
    return toSort(null)
  }
  const may = ofThisRoom(tx, question)
  const thread = inThread(tx, question)
  const sent = thread.length > 0 ? [] : sentHere(tx, question)
  const steps: Step[] = [
    { ...follow(tx, thread), agreed: true },
    followEach(tx, inLinked(tx, question)),
    followEach(tx, aboutNamed(tx, question.text), may),
    followEach(tx, aboutNamed(tx, question.around), may),
    followSent(tx, sent)
  ]
  const known = steps.filter((step) => step.found)
  const first = known[0]?.found
  if (first) {
    // Two records that lead to two chats: neither is certain. A send elsewhere in the DM is no such record.
    const certain =
      first.sure &&
      known.every(
        ({ found, agreed }) =>
          (found!.trace.kind === 'sent' && first.trace.kind !== 'sent') ||
          (agreed && found!.live.chat === first.live.chat)
      )
    return answer(certain ? 'exact' : 'hint', first)
  }
  const dead = steps.find((step) => step.dead)?.dead ?? null
  return (dead && guess(tx, dead)) ?? toSort(dead)
}
