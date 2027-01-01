// Custom build (approve-judge, owner 01.01): the model run behind the Approve gate's judge.
import { homedir } from 'node:os'
import type { JudgeText } from '../orca-plus/outgoing-approval/outgoing-judge'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { generateHqText } from './hq-task-questions'

const JUDGE_MODEL = 'haiku'

export function outgoingJudgeText(store: Store, runtime: OrcaRuntimeService): JudgeText {
  return (prompt, run) => {
    const settings = store.getSettings()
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
        onlyAs: run,
        getAgentEnvResolvers: () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment()
      }
    )
  }
}
