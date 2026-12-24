// Custom build (router v3 T2): A2 wired to Orca+ — the router's own sends, and the waitings whose answer
// went to their chat, tell which 👾'd message a chat already has.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import type { HqIntakeAnswer } from './hq-intake-answers'
import { hqRouterReportLine, hqRouterTakenBy } from './hq-router-card-state'
import type { HqRouterSendFirstDeps } from './hq-router-send-first'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const REPORT_LOOKBACK_MS = 24 * 60 * 60_000

/** One load for all asks of a synchronous run: nothing else can write in between. */
function oncePerRun<T>(load: () => T): () => T {
  let held: { value: T } | null = null
  return () => {
    if (!held) {
      held = { value: load() }
      queueMicrotask(() => (held = null))
    }
    return held.value
  }
}

/** The `taken` dep of the 👾 watch; undefined while the router is off (no send-first deps). */
export function hqRouterTakenOf(
  runtime: Pick<OrcaRuntimeService, 'pulseListWaitings' | 'pulseRouter'>,
  sendFirst: HqRouterSendFirstDeps | undefined,
  answers: () => readonly HqIntakeAnswer[],
  /** Router v3 T1's series setting. */
  seriesMs?: () => number,
  /** Owner 09.12: a chat has it — the bell line «уже в <чат>, сделано|в работе». */
  onAlready?: (draft: HqIntakeDraft, taken: HqIntakeTaken, done: boolean) => void
): ((draft: HqIntakeDraft) => HqIntakeTaken | null) | undefined {
  if (!sendFirst) {
    return undefined
  }
  // Why: a pass may ask for many cards at once, and each of these reads takes tens of ms.
  const turns = oncePerRun(() => sendFirst.finishedTurns(sendFirst.now() - REPORT_LOOKBACK_MS))
  const answered = oncePerRun(answers)
  const waitingsById = oncePerRun(
    () =>
      new Map(
        runtime.pulseListWaitings({ direction: 'on-them' }).map((waiting) => [waiting.id, waiting])
      )
  )
  const chatInfo = (chat: string): Pick<HqIntakeTaken, 'title' | 'report'> => {
    const last = turns()
      .filter((turn) => turn.chat === chat)
      .sort((a, b) => b.at - a.at)[0]
    return {
      title: runtime.pulseRouter().chatName(chat),
      report: last ? hqRouterReportLine(last.text) || null : null
    }
  }
  const takenBy = (draft: HqIntakeDraft): { taken: HqIntakeTaken; done: boolean } | null => {
    // Owner 09.12: whatever way the chat got it (owner's Send, a passed answer, its reply in the thread).
    const mark = runtime.pulseRouter().aiMarkOf(draft.channel, draft.ts)
    if (mark) {
      return {
        taken: { chat: mark.liveChat, at: mark.at, ...chatInfo(mark.liveChat) },
        done: mark.doneAt !== null
      }
    }
    const taken = hqRouterTakenBy(draft, {
      sends: sendFirst.sends,
      answers: answered(),
      seriesMs: seriesMs?.(),
      passedTo: (waitingId) => {
        const waiting = waitingsById().get(waitingId)
        // Why (router v3 T2b): a skipped answer (Skip, a thanks) reached no chat.
        // Codex 04.12: the chat the owner sent it to wins; the asker is only the fallback.
        if (!waiting || waiting.replyDeliveredAt == null || waiting.replySkipped) {
          return null
        }
        // Why (Codex 03.12): the succession chain (T3) — a closed asker's answer went on to its heir;
        // the chat the owner picked got it itself (Codex r3).
        const chat =
          waiting.replyDeliveredTo ??
          (waiting.agentSessionId ? runtime.pulseRouter().liveChat(waiting.agentSessionId) : null)
        return chat ? { chat, at: waiting.replyDeliveredAt } : null
      },
      chatInfo
    })
    return taken ? { taken, done: false } : null
  }
  return (draft) => {
    const found = takenBy(draft)
    if (found) {
      onAlready?.(draft, found.taken, found.done)
    }
    return found?.taken ?? null
  }
}
