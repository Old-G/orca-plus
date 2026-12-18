// Custom build (hq-notes-dedup): «Выгрузка за март готова?» and «готовность выгрузки за март» are the
// same note. Word stems are compared, so word order and endings do not matter; differing numbers
// (MR !215 vs !222) always keep two notes apart. Meaning-level matches are the agent's job.
import type { PulseWaiting, PulseWaitingInput } from './pulse-types'
import { parseClickUpWaitingRef } from './hq-clickup-waiting-source'
import { hqPlaceKey } from './hq-ledger'
import { parseSlackMessageRef } from './hq-waiting-replies'

const MIN_SIMILARITY = 0.8
const STEM_LENGTH = 5

function words(title: string): string[] {
  return (
    title
      .toLowerCase()
      // ё → е, escaped: the orcad bundle that carries this must stay ASCII.
      .replace(/\u0451/g, '\u0435')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3 || /^\p{N}+$/u.test(word))
  )
}

function stems(title: string): Set<string> {
  return new Set(
    words(title).map((word) => (/^\p{N}+$/u.test(word) ? word : word.slice(0, STEM_LENGTH)))
  )
}

function numbers(title: string): string {
  return words(title)
    .filter((word) => /^\p{N}+$/u.test(word))
    .sort()
    .join(' ')
}

/** Dice coefficient of the two titles' word stems, 0…1. */
export function waitingTitleSimilarity(a: string, b: string): number {
  const left = stems(a)
  const right = stems(b)
  if (left.size === 0 || right.size === 0) {
    return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0
  }
  let shared = 0
  for (const stem of left) {
    if (right.has(stem)) {
      shared += 1
    }
  }
  return (2 * shared) / (left.size + right.size)
}

type WaitingQuestion = Pick<PulseWaitingInput, 'title' | 'personId'> &
  Partial<PulseWaitingInput> &
  Pick<PulseWaiting, 'sentMessageId'>

/** The conversation alone cannot distinguish two comments on the same task. */
export function waitingQuestionAddress(input: { source?: string; sourceRef?: string | null }) {
  const source = input.source?.trim()
  const ref =
    input.sourceRef?.trim() || (source && /^(?:https?:\/\/|[a-z]+:)/.test(source) ? source : '')
  if (!ref) {
    return null
  }
  const clickup = parseClickUpWaitingRef(ref)
  if (clickup) {
    return 'taskRef' in clickup
      ? {
          ref,
          place: `clickup:${clickup.taskRef}`,
          message: clickup.commentId && `comment:${clickup.commentId}`,
          workspace: clickup.workspaceId
        }
      : {
          ref,
          place: `clickup:chat:${clickup.channelId}`,
          message: clickup.messageId && `message:${clickup.messageId}`,
          workspace: clickup.workspaceId
        }
  }
  const place = /^(?:clickup:|https:\/\/app\.clickup\.com\/)/.test(ref) ? null : hqPlaceKey(ref)
  const note = place?.startsWith('gitlab:') ? /#note_(\d+)$/.exec(ref)?.[1] : null
  const message = parseSlackMessageRef(ref)?.ts ?? (note ? `note:${note}` : null)
  return { ref, place, message, workspace: null }
}

function sameQuestion(waiting: PulseWaiting, input: WaitingQuestion): boolean {
  const provider = /^(?:slack|clickup|gitlab|gmail)$/
  if (
    (input.direction && waiting.direction !== input.direction) ||
    (input.source &&
      provider.test(input.source) &&
      provider.test(waiting.source) &&
      input.source !== waiting.source) ||
    (waiting.project && input.project && waiting.project !== input.project) ||
    (waiting.agentSessionId &&
      input.agentSessionId &&
      waiting.agentSessionId !== input.agentSessionId) ||
    (waiting.sentMessageId && input.sentMessageId && waiting.sentMessageId !== input.sentMessageId)
  ) {
    return false
  }
  const previous = waitingQuestionAddress(waiting)
  const next = waitingQuestionAddress(input)
  if (!previous?.place || !next?.place) {
    return previous?.ref === next?.ref
  }
  return (
    previous.place === next.place &&
    previous.message === next.message &&
    (!previous.workspace || !next.workspace || previous.workspace === next.workspace)
  )
}

/** Fuzzy title matching is only a tie-breaker inside one question. */
export function findDuplicateWaiting(
  open: readonly PulseWaiting[],
  input: WaitingQuestion
): PulseWaiting | null {
  const personId = input.personId ?? null
  return (
    open.find(
      (waiting) =>
        waiting.status === 'open' &&
        waiting.personId === personId &&
        sameQuestion(waiting, input) &&
        numbers(waiting.title) === numbers(input.title) &&
        waitingTitleSimilarity(waiting.title, input.title) >= MIN_SIMILARITY
    ) ?? null
  )
}
