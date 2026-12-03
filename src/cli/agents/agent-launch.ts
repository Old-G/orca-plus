import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch
} from './agent-launch-request'
import { getRequiredStringFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import { CLAUDE_SUBSCRIPTION_SESSION_OPTION } from '../../shared/claude-subscriptions'
import { linkLaunchedChat } from '../hq-chat-link'
import { agentLaunchPresentation } from '../../shared/agent-launch/agent-launch-presentation'
import { continuesOwnHandoff, handoffStartedByOrca } from '../hq-handoff-claim'
import { claimHqTaskLock, withHqTaskLock } from '../hq-task-lock'

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const launch = readCliAgentLaunch(flags, parseCliAgent(getRequiredStringFlag(flags, 'agent')), {
      createsWorktree: false
    })
    // Custom build (claude-subscriptions): pins this session to a Claude subscription (`base` = main sign-in).
    const subscription = getOptionalStringFlag(flags, 'subscription')
    if (subscription) {
      launch.sessionOptions = {
        ...launch.sessionOptions,
        [CLAUDE_SUBSCRIPTION_SESSION_OPTION]: subscription
      }
    }
    if (client.isRemote && !flags.has('worktree')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
      )
    }
    const selector = flags.get('worktree')
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree = current
      ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
      : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities) {
      if (launch.operationId) {
        throw new RuntimeClientError(
          'agent_session_operation_unknown',
          'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
        )
      }
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot start agents from the CLI. Update Orca on the execution host.'
      )
    }
    const startedByOrca = await handoffStartedByOrca(client, launch.prompt?.text)
    if (startedByOrca) {
      console.log(json ? JSON.stringify({ started: false, message: startedByOrca }) : startedByOrca)
      return
    }
    // Custom build (hq-task-lock, A3): one open chat per plan row; a second launch of it is refused.
    const hold = await claimHqTaskLock(client, flags, launch)
    const result = await withHqTaskLock(hold, () =>
      callAgentLaunch(
        client,
        launch,
        {
          target: { kind: 'existing', worktree },
          // Custom build (T6): --focus from an agent chat lists the chat without switching to it.
          presentation: agentLaunchPresentation(flags.get('focus') === true)
        },
        capabilities,
        rawArgs
      )
    )
    // Custom build (hq-plus-chat-tree): the calling chat is the new chat's parent in HQ+.
    // Custom build (hq-handoff-parked, T7): a chat starting its own successor parks itself on Orca+.
    // Custom build (hq-task-lock, D1): so does a chat starting the next chat of its own plan row.
    await linkLaunchedChat(
      client,
      result.result,
      continuesOwnHandoff(launch.prompt?.text) || hold?.continuesOwnRow === true
    )
    printResult(result, json, formatAgentLaunch)
  }
}
