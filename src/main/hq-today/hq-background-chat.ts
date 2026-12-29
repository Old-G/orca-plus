// Custom build (hq-clickup-review, hq-plus-routing): a Claude chat Orca+ starts by itself — opened
// beside the owner's work, never in front of it, its permission set before any task goes in.
import { HQ_CHAT_ROLE_SESSION_OPTION, type HqChatRole } from '../../shared/hq-chat-role'
import { randomUUID } from 'node:crypto'
import type { RuntimeCommandsPart } from '../runtime/construction/runtime-commands-part'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { agentSessionAccountHomePath } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { structuredAgentSettingsEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { resolveHostAgentBaseEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { structuredAgentCommandPlan } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { expandHomeArgs } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  claudeDiscoveryArgs,
  claudeDiscoveryOptions
} from '../claude/structured/launch/claude-discovery-options'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { AGENT_LAUNCH_METHODS } from '../runtime/rpc/methods/agent-launch/agent-launch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  outgoingGateEffective,
  outgoingGatePlaces
} from '../orca-plus/outgoing-approval/outgoing-gate-effective'

export type HqBackgroundChatTarget =
  | { kind: 'existing'; worktreeId: string }
  /** A fresh worktree of the repo, branched from `baseBranch` (the repo's default when absent). */
  | { kind: 'new-worktree'; repoId: string; name: string; baseBranch?: string }

export type HqBackgroundChatLaunch =
  | { ok: true; sessionId: string; worktreeId: string; tabId?: string }
  /** `opened`: something did open, only not the chat that was asked for. */
  | { ok: false; error: string; opened?: true }

/** The chat the launch opened; null when it opened a terminal instead. */
function readLaunchedChat(
  result: unknown
): { sessionId: string; worktreeId: string | null; tabId?: string } | null {
  const outcome: unknown =
    result && typeof result === 'object' ? Reflect.get(result, 'outcome') : null
  if (!outcome || typeof outcome !== 'object' || Reflect.get(outcome, 'kind') !== 'structured') {
    return null
  }
  const sessionId: unknown = Reflect.get(outcome, 'sessionId')
  const tabId: unknown = Reflect.get(outcome, 'tabId')
  const worktreeId: unknown =
    result && typeof result === 'object' ? Reflect.get(result, 'worktreeId') : null
  return typeof sessionId === 'string'
    ? {
        sessionId,
        worktreeId: typeof worktreeId === 'string' ? worktreeId : null,
        ...(typeof tabId === 'string' ? { tabId } : {})
      }
    : null
}

/** An empty chat. Set permissions before submitting the task. */
export async function launchHqBackgroundChat(
  runtime: OrcaRuntimeService,
  target: HqBackgroundChatTarget,
  options?: {
    role?: HqChatRole
    agent?: 'claude' | 'codex'
    take?: { model: string; effort: 'high' }
    /** Custom build (hq-intake-light): from hqIntakeLaunchMark. */
    intakeMark?: Record<string, string>
  }
): Promise<HqBackgroundChatLaunch> {
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: AGENT_LAUNCH_METHODS
  })
  const response = await dispatcher.dispatch({
    id: randomUUID(),
    authToken: '',
    method: 'agent.launch',
    params: {
      agent: options?.agent ?? 'claude',
      ...(options?.role
        ? {
            surface: 'chat',
            sessionOptions: {
              ...options.take,
              ...options.intakeMark,
              [HQ_CHAT_ROLE_SESSION_OPTION]: options.role
            }
          }
        : options?.intakeMark
          ? { sessionOptions: options.intakeMark }
          : {}),
      target:
        target.kind === 'existing'
          ? { kind: 'existing', worktree: `id:${target.worktreeId}` }
          : {
              kind: 'create-worktree',
              create: {
                repo: `id:${target.repoId}`,
                name: target.name,
                ...(target.baseBranch ? { baseBranch: target.baseBranch } : {})
              }
            },
      // Why: the chat opens beside the owner's work, never in front of it.
      presentation: 'background',
      nativeChatDefault: true
    }
  })
  if (!response.ok) {
    return { ok: false, error: response.error.message }
  }
  const chat = readLaunchedChat(response.result)
  if (!chat) {
    return { ok: false, error: 'The agent started in a terminal.', opened: true }
  }
  const worktreeId = chat.worktreeId ?? (target.kind === 'existing' ? target.worktreeId : null)
  if (!worktreeId) {
    return {
      ok: false,
      error: 'The launch did not say which worktree the chat opened in.',
      opened: true
    }
  }
  return {
    ok: true,
    sessionId: chat.sessionId,
    worktreeId,
    ...(chat.tabId ? { tabId: chat.tabId } : {})
  }
}

/** Saves a permission mode on the chat's record; its agent starts with it on the first send. */
async function setHqChatPermission(
  sessionId: string,
  caller: string,
  mode: 'auto' | 'full-access'
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const fence = host?.deps.store.getRecord(sessionId)?.lease.runtimeFence
  if (!host || !fence) {
    return false
  }
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
  const result = await host.mutations
    .setOption(
      { callerKey: `trusted-local:${caller}:${sessionId}` },
      {
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
            sessionId,
            fields
          })
        },
        ...fields
      }
    )
    .catch(() => null)
  return result?.ok === true && host.deps.store.getRecord(sessionId)?.permissionMode === mode
}

/**
 * Full access for a chat Orca+ opened for the owner's own work (Codex fixers, router, HQ launches).
 * Why: Auto stopped fixing chats at merge and deploy and made them ask the owner (08.12, «во всех таких
 * чатах при открытии — Full access»). Without the Approve gate hook messages to people would go out
 * unheld, so the chat stays in Auto then.
 */
export async function openHqChatWithFullAccess(
  sessionId: string,
  caller: string,
  context: HqFullAccessContext
): Promise<boolean> {
  const gate = await hqChatGateEffective(sessionId, context)
  return setHqChatPermission(sessionId, caller, gate ? 'full-access' : 'auto')
}

export type HqFullAccessContext = {
  runtime: { parts: { commands: Pick<RuntimeCommandsPart, 'resolveRuntimeFileTarget'> } }
  store: Pick<Store, 'getSettings'>
}

/** Whether the Approve gate runs for this chat's launch: its folder as the launcher resolves it (Codex
 *  09.12: a worktree chat pins none and resolves its workspace), every account folder it may pick, and the
 *  configured Claude arguments. Anything unresolved keeps Auto. */
async function hqChatGateEffective(
  sessionId: string,
  { runtime, store }: HqFullAccessContext
): Promise<boolean> {
  const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
  if (!record) {
    return false
  }
  const projectDir =
    record.launchDirectory ??
    (await runtime.parts.commands
      .resolveRuntimeFileTarget(`id:${record.location.workspaceId}`)
      .then((target) => target.worktree.path || null)
      .catch(() => null))
  try {
    const settings = store.getSettings()
    const agentEnv = structuredAgentSettingsEnv('claude', settings)
    // Why all three layers (Codex r2/r3 09.12): the spawn lays the login-shell environment and the agent
    // overlay over the app's own process.env, so a hook switch set in any of them reaches Claude.
    const env = overlayEnvironmentVariables(
      overlayEnvironmentVariables(
        cloneDefinedEnv(process.env),
        await resolveHostAgentBaseEnvironment(settings),
        process.platform
      ),
      agentEnv,
      process.platform
    )
    // Why the command too (ship review 09.12): a configured `claude --settings x.json` reaches Claude like
    // its launch arguments; a command that cannot be read leaves the launch unconfirmed. Its `~/` is
    // expanded as the launcher does (Codex r1 09.12), or a `--settings ~/x.json` would be read elsewhere.
    const command = settings.agentCmdOverrides?.claude?.trim() ?? ''
    const plan = command ? structuredAgentCommandPlan(command, process.platform) : null
    const prefixArgs = command
      ? plan
        ? expandHomeArgs(plan.prefixArgs, env.HOME ?? env.USERPROFILE)
        : null
      : []
    // Why the filtered arguments (Codex r1 09.12): the launcher drops SDK-owned flags such as
    // --setting-sources and passes its own, so the check reads what Claude really gets.
    const configuredArgs = claudeDiscoveryArgs(
      claudeDiscoveryOptions({
        configuredArgs: structuredAgentConfiguredArgs('claude', settings),
        homePath: env.HOME ?? env.USERPROFILE
      })
    )
    return await outgoingGateEffective(
      outgoingGatePlaces({
        projectDir,
        accountDirs: [
          agentSessionAccountHomePath(record.accountHome),
          // Why the agent override, not env (Codex r3 09.12): the launcher strips an inherited
          // CLAUDE_CONFIG_DIR, so only the explicit per-agent one can name the account folder.
          agentEnv?.CLAUDE_CONFIG_DIR,
          getClaudeProfileRouter()?.systemDefaultHome()
        ],
        configuredArgs,
        prefixArgs,
        program: plan?.program ?? null,
        env
      })
    )
  } catch (error) {
    console.warn('[hq-background-chat] Full access check failed; chat stays in Auto', error)
    return false
  }
}

function cloneDefinedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

/** Auto for a chat a third party can start (an automatic ClickUp review): its read-only rule is only a prompt. */
export async function limitHqChatToAuto(sessionId: string, caller: string): Promise<boolean> {
  return setHqChatPermission(sessionId, caller, 'auto')
}
