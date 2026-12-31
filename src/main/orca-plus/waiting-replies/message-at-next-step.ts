// Custom build (message-into-turn, owner 31.12): which messages Claude reads once its running step ends. Orca
// lets a message into the turn by cutting that step. This is what a person who types wants; a letter Orca+
// hands over must not stop a command it knows nothing of. And no message may cut a step held by an Approve
// card: the cut ends the hook that holds the command, and Claude is told that the owner refused it (61
// messages came to such chats in three days). Orca's own agent mail waits for the step, and so do these.
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'

type Message = Pick<StructuredAgentSessionDispatchInput, 'sessionId' | 'body' | 'prependedContext'>

/** Every message Orca+ writes opens with its name. */
const HEAD = 'Orca+ '

let atCard: (sessionId: string) => boolean = () => false

/** Tells which chats hold a command for the owner's Approve. */
export function bindChatsAtCard(read: (sessionId: string) => boolean): void {
  atCard = read
}

export function writtenByOrcaPlus(text: string): boolean {
  return text.startsWith(HEAD)
}

export function readAtNextStep(message: Message): boolean {
  return writtenByOrcaPlus(ownWords(message)) || standsAtCard(message.sessionId)
}

/** The message without what Orca put ahead of it. */
function ownWords({ body, prependedContext: ahead }: Message): string {
  const first = body.blocks[ahead && 'blocks' in ahead ? ahead.blocks : 0]
  const text = first?.type === 'text' ? first.text : ''
  return ahead && 'textChars' in ahead ? text.slice(ahead.textChars) : text
}

function standsAtCard(sessionId: string): boolean {
  try {
    return atCard(sessionId)
  } catch (error) {
    // Why: a message read a step later costs less than a command cut at its card.
    console.warn('[message-into-turn] Approve cards not read; the step is not cut:', error)
    return true
  }
}
