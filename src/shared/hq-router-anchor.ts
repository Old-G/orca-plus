// Custom build (router v4 T3, owner 08.12 «делай»): the chat for a 👾 found without a model. The anchor is
// our own message the person answers — ours in the same thread; in a DM with no thread, our last message
// to them before the answer. From the chat that sent it: the work it wrote for, that work's live successor
// (handoff, chat 2, a Lead's handover); closed with no successor → brought back (`--revive`); a closed
// worker → its live Lead. Every answer carries its chain, one line, for the card and the explain.
// No anchor, or two chats wrote to the person since their last word → no answer: the dispatcher's input.
// No runtime imports: main, the replay and the renderer read it.

export type HqAnchorStepKind =
  /** Our message in the thread / our last message in the DM: the chat that sent it. */
  | 'anchor'
  /** A one-off chat writes for the work of the chat that launched it. */
  | 'work'
  /** The work went on in another chat (handoff, chat 2). */
  | 'handoff'
  /** A Lead's work went to another Lead (a plan or `orca hq reassign`). */
  | 'lead-handover'
  /** The chat is closed; its Lead takes the answer. */
  | 'lead'
  /** The chat is closed and nothing carries it on: it is brought back. */
  | 'revive'

export type HqAnchorStep = { kind: HqAnchorStepKind; chat: string }

export type HqAnchorPlace = {
  channel: string
  /** Our message's ts. */
  ts: string
  /** thread: ours in the same thread; dm: our last message in the DM before the answer. */
  via: 'thread' | 'dm'
  at: number
}

/** Stands on a card for an anchor whose chat is outside its room: a veto that names no chat. */
export const HQ_ANCHOR_OUTSIDE = 'outside-scope'

export type HqAnchorResolution =
  | {
      ok: true
      target: string
      /** The target is closed: the send brings it back (`orca chat send … --revive`). */
      revive: boolean
      /** Our message was written for another chat's work: the answer waits for the owner. */
      otherWork?: boolean
      anchor: HqAnchorPlace
      chain: HqAnchorStep[]
      /** One line, code-written: the chain from our message to the target. */
      why: string
    }
  | {
      ok: false
      /** no-anchor: nothing of ours to answer; two-chats: more than one chat wrote to them; no-chat: the
       *  message of ours has no chat (an automation with no session). */
      reason: 'no-anchor' | 'two-chats' | 'no-chat'
      anchor: HqAnchorPlace | null
      /** For two-chats: the chats the person may answer, newest first. */
      candidates: string[]
      why: string
    }

const VERB: Record<HqAnchorStepKind, string> = {
  anchor: 'our message came from',
  work: 'its work is',
  handoff: 'handed off to',
  'lead-handover': 'its Lead handed over to',
  lead: 'closed; its Lead',
  revive: 'closed, nothing carries it on — bring back'
}

const name = (id: string, names: (id: string) => string): string =>
  `«${names(id).replace(/\s+/g, ' ').trim().slice(0, 60)}»`

/** «Our message in this thread came from «A» → handed off to «A2» → closed; its Lead «L»». */
export function hqAnchorWhy(
  anchor: HqAnchorPlace,
  chain: readonly HqAnchorStep[],
  names: (id: string) => string
): string {
  const where = anchor.via === 'thread' ? 'in this thread' : 'last in this DM'
  return chain
    .map((step, index) =>
      index === 0
        ? `Our message ${where} came from ${name(step.chat, names)}`
        : `${VERB[step.kind]} ${name(step.chat, names)}`
    )
    .join(' → ')
}

/** The no-answer line: what the resolver saw, for the dispatcher and the card. */
export function hqAnchorNoneWhy(
  reason: 'no-anchor' | 'two-chats' | 'no-chat',
  candidates: readonly string[],
  names: (id: string) => string
): string {
  if (reason === 'two-chats') {
    return `${candidates.length} chats wrote to them since their last word: ${candidates
      .map((id) => name(id, names))
      .join(', ')}`
  }
  return reason === 'no-chat'
    ? 'Our message there has no chat behind it'
    : 'No message of ours they answer (not in a thread of ours, no DM of ours before it)'
}
