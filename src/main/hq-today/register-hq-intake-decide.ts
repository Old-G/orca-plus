// Custom build (hq-intake-decide, owner 03.11, plan stage 20.3): how the Slack ledger asks for a new
// conversation's place — the larger model's whole decision (project, chat, whose move, certainty, why)
// using open chats and questions in the same room. It falls back to the small
// model's guess when the day's decisions are spent or the larger one gave nothing usable.
import { hqRouterGuessContext } from './hq-router-guess'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { slackTextLinks } from '../slack/slack-reader-api'
import type { HqLedgerGuess } from '../orca-plus/pulse/pulse-ledger'
import type { HqLedgerDecision } from '../orca-plus/pulse/pulse-ledger-decision'
import { guessHqLedger } from './hq-ledger-guess'
import { decideHqIntake, hqIntakeBudget } from './hq-intake-decide'
import type { HqSlackLedgerDeps } from './hq-slack-ledger-reader'
import { generateHqText } from './hq-task-questions'

// Why sonnet (owner, 03.11): linking a message to the right chat needs more than routing does.
const DECIDE_MODEL = 'sonnet'
const GUESS_MODEL = 'haiku'
/** Why: tens of new talks a day; a runaway day falls back to the small model, not to a bill. */
const DECISIONS_PER_DAY = 150

export function hqIntakeDecider(
  store: Store,
  runtime: OrcaRuntimeService
): Pick<HqSlackLedgerDeps, 'guess' | 'setGuess'> {
  const budget = hqIntakeBudget(DECISIONS_PER_DAY, {
    since: (dayStart) => runtime.pulseLedgerDecisionAttemptsSince(dayStart),
    note: () => runtime.pulseNoteLedgerDecisionAttempt()
  })
  return {
    guess: async (message, author, fromOwner, context) => {
      const hqPath = store.getSettings().hqPath
      if (!hqPath) {
        return null
      }
      const place = { ...message, authorSlackId: fromOwner ? null : message.user }
      const scoped = await hqRouterGuessContext(
        runtime,
        hqPath,
        place,
        { text: message.text, links: slackTextLinks(message.rawText) },
        true
      ).catch(() => null)
      if (!scoped) {
        return null
      }
      if (scoped.fixed) {
        return {
          how: 'named',
          project: scoped.project,
          state: fromOwner ? 'fyi' : 'you',
          gist: null
        }
      }
      const input = {
        author,
        fromOwner,
        dm: message.dm,
        text: message.text,
        links: slackTextLinks(message.rawText),
        context: message.threadTs ? context : []
      }
      const generate = (model: string) => async (prompt: string) => {
        if (hqPath !== store.getSettings().hqPath || !(await scoped.current())) {
          return { ok: false as const, error: 'Source room changed' }
        }
        return generateHqText(
          prompt,
          { emptyResultName: 'ledger guess', operation: 'hq-ledger-guess', model },
          {
            settings: store.getSettings(),
            cwd: hqPath,
            getAgentEnvResolvers: () =>
              runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
          }
        )
      }
      const pages = scoped.pages
      if (budget(new Date().setHours(0, 0, 0, 0))) {
        const decision = await decideHqIntake(
          {
            ...input,
            chats: scoped.chats,
            waitings: scoped.questions,
            hints: []
          },
          { pages, generate: generate(DECIDE_MODEL) }
        )
        if (decision) {
          return decision
        }
      }
      return guessHqLedger(input, {
        pages,
        authorProjects: scoped.authorProjects,
        generate: generate(GUESS_MODEL)
      })
    },
    setGuess: (id, guess: HqLedgerGuess | HqLedgerDecision) =>
      'chat' in guess
        ? runtime.pulseSetLedgerDecision(id, guess)
        : runtime.pulseSetLedgerGuess(id, guess)
  }
}
