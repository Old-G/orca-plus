// Custom build (approve-judge, owner 01.01): the model run behind the Approve gate's judge.
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import type { JudgeText } from '../orca-plus/outgoing-approval/outgoing-judge'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { generateHqText, hqTaskQuestionsParams } from './hq-task-questions'

const JUDGE_MODEL = 'haiku'

export function outgoingJudgeText(store: Store, runtime: OrcaRuntimeService): JudgeText {
  return async (prompt, transcript) => {
    const resolvers = runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
    const account = await resolvers?.prepareForClaudeLaunch?.()
    const home = account?.configDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
    // Why: a command of one account, or of a chat in WSL, is not for another account to read.
    if (!transcript?.startsWith(join(home, 'projects') + sep)) {
      return { ok: false, error: 'the chat runs on another Claude account' }
    }
    const settings = store.getSettings()
    // Why: the owner's own launch command may set another account after this check.
    if (hqTaskQuestionsParams(settings).agentCommandOverride) {
      return { ok: false, error: 'Claude starts by a command of the owner' }
    }
    return generateHqText(
      prompt,
      // Why no transcript: a held command may carry a secret.
      {
        emptyResultName: 'held command verdict',
        operation: 'hq-approve-judge',
        model: JUDGE_MODEL,
        noTranscript: true
      },
      {
        settings,
        cwd: settings.hqPath || homedir(),
        // Why the prepared one: the owner may switch accounts between the check and the run.
        getAgentEnvResolvers: () =>
          account ? { ...resolvers, prepareForClaudeLaunch: async () => account } : resolvers
      }
    )
  }
}
