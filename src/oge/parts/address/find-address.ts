import type { OgeTx } from '../../store/oge-tx'
import {
  guessLeadByName,
  isOpenChat,
  leadOfChat,
  liveChatOfWork,
  type LiveChat
} from '../works/live-chat'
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

type Found = { trace: Trace; live: LiveChat }
type Followed = { found: Found | null; dead: Trace | null }

const workOf = (trace: Trace): string => trace.work ?? `chat:${trace.chat}`

/** Who wrote here goes first; the chat it wrote for is next, by what that one handed on. */
function liveOf(tx: OgeTx, trace: Trace): LiveChat | null {
  if (isOpenChat(tx.get('chat', trace.chat))) {
    return { chat: trace.chat, via: 'same' }
  }
  const meant = trace.writtenFor
    ? liveChatOfWork(tx, workOf(trace), { chat: trace.writtenFor })
    : null
  return meant ?? liveChatOfWork(tx, workOf(trace), { chat: trace.chat })
}

/** The works a trace may speak for: a chat's own one and the one it wrote this for. */
const worksOf = (tx: OgeTx, trace: Trace): string[] => [
  workOf(trace),
  String(tx.all('SELECT work_id FROM works_chat WHERE chat = ?', trace.chat)[0]?.work_id ?? '')
]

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
    const live = liveOf(tx, trace)
    if (live && may(trace, live)) {
      return { found: { trace, live }, dead }
    }
    dead ??= trace
    if (trace.choice) {
      break // the owner took this thread away from whoever was here before
    }
  }
  return { found: null, dead }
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

const answer = (trust: AddressTrust, { trace, live }: Found): Address => ({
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

/** A lead whose name is like that of the chat or the lead the record ends at. */
function guess(tx: OgeTx, dead: Trace): Address | null {
  for (const chat of [dead.writtenFor, dead.chat, leadOfChat(tx, dead.chat)]) {
    const address = chat && tx.get('chat', chat)?.address
    const alike = address ? guessLeadByName(tx, String(address)) : null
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
  const steps = [
    follow(tx, thread),
    follow(tx, inLinked(tx, question)),
    follow(tx, aboutNamed(tx, question.text), may),
    follow(tx, aboutNamed(tx, question.around), may),
    follow(tx, sent)
  ]
  const exact = steps.flatMap(({ found }) => found ?? [])
  const first = exact[0]
  if (first) {
    const works = new Set(sent.map(workOf))
    const certain =
      (first.trace.kind !== 'sent' || works.size === 1) &&
      // Two records that lead to two chats: neither is certain.
      exact.every(({ trace, live }) => trace.kind === 'sent' || live.chat === first.live.chat)
    return answer(certain ? 'exact' : 'hint', first)
  }
  const dead = steps.find((step) => step.dead)?.dead ?? null
  return (dead && guess(tx, dead)) ?? toSort(dead)
}
