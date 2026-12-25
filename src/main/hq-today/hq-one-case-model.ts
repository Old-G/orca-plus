// Custom build (hq-one-case): the router's own models behind «is it the same matter» and «does it answer us».
import {
  hqAnswerJevBody,
  hqAnswersNone,
  hqCaseFallbackAnswer,
  hqCaseJevAnswer,
  hqCaseJevBody,
  hqCasePrompt
} from '../../shared/hq-one-case'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqCaseModel } from './hq-one-case-pass'
import { HQ_ROUTER_JEV_TIMEOUT_MS } from '../../shared/hq-router'
import { HQ_ROUTER_FALLBACK_MODEL, hqRouterJevCall } from './hq-router'
import { withTimeout } from './hq-router-wait'
import { hqRouterSavedKey } from './register-hq-router'
import { generateHqText } from './hq-task-questions'

/** The card waits for this turn, so a slow small model is given up: the message is then shown. */
const FALLBACK_MS = 12_000

async function askJev(store: Store, body: Record<string, unknown>): Promise<unknown> {
  const key = hqRouterSavedKey(store)
  return key
    ? withTimeout((signal) => hqRouterJevCall(key)(body, signal), HQ_ROUTER_JEV_TIMEOUT_MS)
    : null
}

export function hqCaseModel(store: Store, runtime: OrcaRuntimeService): HqCaseModel {
  return async (ask) => {
    const response = await askJev(store, hqCaseJevBody(ask))
    if (response) {
      return hqCaseJevAnswer(response, ask)
    }
    const settings = store.getSettings()
    const { hqPath } = settings
    if (!hqPath || ask.cards.length + ask.fresh.length < 2) {
      return null
    }
    const said = await withTimeout(
      () =>
        generateHqText(
          hqCasePrompt(ask),
          {
            emptyResultName: 'same matter',
            operation: 'hq-slack-intake',
            model: HQ_ROUTER_FALLBACK_MODEL
          },
          {
            settings,
            cwd: hqPath,
            getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers()
          }
        ),
      FALLBACK_MS
    )
    return said?.ok ? hqCaseFallbackAnswer(said.text, ask) : null
  }
}

/** Whether a DM message surely answers none of the questions; no answer of the model means «it may». */
export type HqAnswersNone = (
  questions: readonly string[],
  said: string,
  before: readonly string[]
) => Promise<boolean>

export function hqAnswersNoneModel(store: Store): HqAnswersNone {
  return async (questions, said, before) =>
    hqAnswersNone(await askJev(store, hqAnswerJevBody(questions, said, before)))
}
