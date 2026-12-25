// One object for the owner's press on a project, from the window (IPC) and the phone (RPC) alike: presses of
// one card share one send and one answer, whichever device, project or lost link they come from.
import { hqIntakeContent } from '../../shared/hq-intake-content'
import {
  HQ_SEND_ON_ITS_WAY,
  hqSendToProjectStop,
  type HqProjectLeadState,
  type HqSendToProjectResult
} from '../../shared/hq-send-to-project'
import { readHqIntake } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { projectLeadStates } from './hq-project-lead-states'
import { isSelection, sendToProject, type SendToProjectCard } from './hq-send-to-project'

export type HqCardToProject = {
  send: (slug: unknown, chosen: unknown) => Promise<HqSendToProjectResult>
  states: (slugs: unknown, chosen: unknown) => Promise<HqProjectLeadState[]>
}

/** Well under the phone's 30 s: opening a lead may take longer, and silence would read as a failure. */
const ANSWER_MS = 12_000
const KEPT_MS = 15 * 60_000

type Job = { project: string; done: Promise<HqSendToProjectResult> }

export function cardToProjectActions(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard
): HqCardToProject {
  const running = new Map<string, Job>()
  const outcomes = new Map<string, { result: HqSendToProjectResult; at: number }>()

  const outcomeOf = (key: string): HqSendToProjectResult | undefined => {
    for (const [other, { at }] of outcomes) {
      if (Date.now() - at >= KEPT_MS) {
        outcomes.delete(other)
      }
    }
    return outcomes.get(key)?.result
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

  const start = (key: string, slug: string, chosen: Parameters<typeof sendToProject>[4]): Job => {
    const before = outcomeOf(key)
    const done = sendToProject(runtime, store, cards, slug, chosen)
      .catch((error: unknown) => {
        console.warn('[hq-router] a card was not sent to its project:', error)
        return hqSendToProjectStop('error')
      })
      .then((result) => {
        const settled = whereItWent(result, before)
        outcomes.set(key, { result: settled, at: Date.now() })
        running.delete(key)
        return settled
      })
    const job = { project: slug, done }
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
      const known = running.has(key) ? undefined : outcomeOf(key)
      // Why only while the card is closed: open again, it is his to send again.
      if (known?.state === 'sent' && !cards.current(chosen)) {
        return known
      }
      if (chosen.check && (known?.state === 'partial' || known?.state === 'refused')) {
        return known
      }
      const job = running.get(key) ?? start(key, slug, chosen)
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<HqSendToProjectResult>((resolve) => {
        timer = setTimeout(
          () => resolve({ state: 'waiting', project: job.project, note: HQ_SEND_ON_ITS_WAY }),
          ANSWER_MS
        )
      })
      return Promise.race([job.done, late]).finally(() => clearTimeout(timer))
    },
    states: (slugs, chosen) => projectLeadStates(runtime, store, cards, slugs, chosen)
  }
}

let provided: HqCardToProject | null = null

export function provideHqCardToProject(actions: HqCardToProject | null): void {
  provided = actions
}

export function getHqCardToProject(): HqCardToProject | null {
  return provided
}
