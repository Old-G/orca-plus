// One object for the owner's press on a project, from the window (IPC) and the phone (RPC) alike: presses of
// one card share one send and one answer, whichever device, project or lost link they come from.
import { hqIntakeContent } from '../../shared/hq-intake-content'
import {
  HQ_SEND_ON_ITS_WAY,
  HQ_SENT_IN_PART,
  HQ_WORDS_NOT_SENT,
  hqSendToProjectStop,
  type HqProjectLeadState,
  type HqSendToProjectResult
} from '../../shared/hq-send-to-project'
import { readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { projectLeadStates } from './hq-project-lead-states'
import { isSelection, sendToProject, type SendToProjectCard } from './hq-send-to-project'

/** Well under the phone's 30 s: opening a lead may take longer, and silence would read as a failure. */
const ANSWER_MS = 12_000
const KEPT_MS = 15 * 60_000

export type HqCardToProject = {
  send: (slug: unknown, chosen: unknown) => Promise<HqSendToProjectResult>
  states: (slugs: unknown, chosen: unknown) => Promise<HqProjectLeadState[]>
}

type Chosen = Parameters<typeof sendToProject>[4]
type Refused = Extract<HqSendToProjectResult, { state: 'refused' }>
type Outcome = { result: HqSendToProjectResult; at: number; rows: string[]; words: string }
type Job = { project: string; check: boolean; words: string; done: Promise<HqSendToProjectResult> }

const wordsOf = ({ note, text }: Chosen) => JSON.stringify([note?.trim() ?? '', text ?? null])
const isRefused = (one: HqSendToProjectResult | undefined): one is Refused =>
  one?.state === 'refused'

/** What the earlier press came to once its card is closed or changed: no new send can tell. */
async function afterCardLeft(
  cards: SendToProjectCard,
  chosen: Chosen,
  card: HqIntake,
  { result, rows }: Outcome
): Promise<HqSendToProjectResult> {
  if (result.state === 'refused' || result.state === 'sent') {
    return result.state === 'sent' ? result : hqSendToProjectStop('gone')
  }
  const taken = (sessionId: string, started: boolean): HqSendToProjectResult => {
    const { project } = result
    return rows.some((id) => cards.rowState(id) === 'open')
      ? { state: 'partial', project, sessionId, started, note: HQ_SENT_IN_PART }
      : { state: 'sent', project, sessionId, started }
  }
  if (result.state === 'partial') {
    return taken(result.sessionId, result.started)
  }
  const now = await cards.earlier({ ...chosen, check: true }, card)
  if (now?.state === 'accepted' && now.sessionId) {
    return taken(now.sessionId, false)
  }
  if (now?.state === 'pending') {
    return result
  }
  if (now?.state === 'rejected') {
    return hqSendToProjectStop('rejected')
  }
  const { waitingFor } = result
  // Another check settled the turn and closed the card.
  if (waitingFor && rows.every((id) => cards.rowState(id) === 'sent')) {
    return taken(waitingFor, false)
  }
  return { ...hqSendToProjectStop('no-record'), ...(waitingFor ? { chat: waitingFor } : {}) }
}

export function cardToProjectActions(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard
): HqCardToProject {
  const running = new Map<string, Job>()
  const outcomes = new Map<string, Outcome>()

  const outcomeOf = (key: string): Outcome | undefined => {
    for (const [other, { at }] of outcomes) {
      if (Date.now() - at >= KEPT_MS) {
        outcomes.delete(other)
      }
    }
    return outcomes.get(key)
  }

  /** The earlier press may have named another project; the answer names the one that has the message. */
  const whereItWent = (
    result: HqSendToProjectResult,
    before: HqSendToProjectResult | undefined
  ): HqSendToProjectResult => {
    if (!before || before.state === 'refused' || result.state === 'refused') {
      return result
    }
    const chatOf = (one: typeof before) =>
      one.state === 'waiting' ? one.waitingFor : one.sessionId
    const chat = chatOf(result)
    return chat && chat === chatOf(before) ? { ...result, project: before.project } : result
  }

  const run = async (key: string, slug: string, chosen: Chosen, card: HqIntake) => {
    const before = outcomeOf(key)
    const rows = before?.rows ?? cards.rows(chosen)
    let result: HqSendToProjectResult = await sendToProject(
      runtime,
      store,
      cards,
      slug,
      chosen
    ).catch((error: unknown) => {
      console.warn('[hq-router] a card was not sent to its project:', error)
      return hqSendToProjectStop('error')
    })
    if (isRefused(result) && result.reason === 'gone' && before) {
      result = await afterCardLeft(cards, chosen, card, before)
    } else if (isRefused(result) && result.reason === 'no-record' && isRefused(before?.result)) {
      result = before.result
    }
    result = whereItWent(result, before?.result)
    // Why not «no record»: it says nothing of the press before it, which may still be answered.
    if (!isRefused(result) || result.reason !== 'no-record') {
      const words = before && chosen.check ? before.words : wordsOf(chosen)
      outcomes.set(key, { result, at: Date.now(), rows, words })
    }
    return result
  }

  const start = (key: string, slug: string, chosen: Chosen, card: HqIntake): Job => {
    const prior = running.get(key)
    const work = async (): Promise<HqSendToProjectResult> => {
      // Why: a check sends nothing, so a press that meets one still has its own send to make.
      const found = await prior?.done
      return found && !isRefused(found) ? found : run(key, slug, chosen, card)
    }
    const job: Job = {
      project: slug,
      check: !!chosen.check,
      words: wordsOf(chosen),
      done: work()
        .catch((error: unknown) => {
          console.warn('[hq-router] a card sent to its project has no answer:', error)
          return hqSendToProjectStop('error')
        })
        .finally(() => {
          if (running.get(key) === job) {
            running.delete(key)
          }
        })
    }
    running.set(key, job)
    return job
  }

  return {
    send: async (slug, chosen) => {
      const card = isSelection(chosen) ? readHqIntake(chosen.refId) : null
      if (typeof slug !== 'string' || !slug || !isSelection(chosen) || !card) {
        return hqSendToProjectStop('gone')
      }
      const key = `${chosen.id}\0${hqIntakeContent(card)}`
      const other = running.get(key)
      const joined = other && (chosen.check || !other.check) ? other : undefined
      // Why only a closed card's: open again, it is his to send again.
      const earlier = joined ?? (cards.current(chosen) ? undefined : outcomeOf(key))
      const job = joined ?? start(key, slug, chosen, card)
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<HqSendToProjectResult>((resolve) => {
        timer = setTimeout(
          () => resolve({ state: 'waiting', project: job.project, note: HQ_SEND_ON_ITS_WAY }),
          ANSWER_MS
        )
      })
      const result = await Promise.race([job.done, late]).finally(() => clearTimeout(timer))
      return !isRefused(result) && !chosen.check && earlier && earlier.words !== wordsOf(chosen)
        ? { ...result, notice: HQ_WORDS_NOT_SENT }
        : result
    },
    states: (slugs, chosen) => projectLeadStates(runtime, store, cards, slugs, chosen)
  }
}
