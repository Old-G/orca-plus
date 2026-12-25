import { claudeBotSessionOptions } from './claude-bot-session-options'
import { withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import {
  followsDesktopClaudeSelection,
  prepareClaudeTarget,
  claudeTargetEnv,
  claudeAccountProbe,
  prepareClaudeLaunchAccount
} from './claude-launch-account'
import { assertStructuredAgentResolutionCurrent } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { keptClaudeAgentAccountHome } from '../../relay/claude-kept-agent-account'
import { claudeStructuredPermissionOptions } from './claude-structured-permission-options'
import {
  agentSessionProviderHandleKey,
  agentSessionProviderHandleRoot,
  claudeProviderHandleLeafUuid
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { ClaudeStructuredAuthPolicy } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import {
  claudeChildEnvAsync,
  resolveClaudeChildEnvSources,
  type ClaudeChildEnvSources,
  type ClaudeEnvDeps
} from './claude-structured-child-env'
import { claudeArtifactSettingsForRole, withClaudeArtifactChoice } from './claude-artifact-env'
import {
  HQ_INTAKE_LIGHT_DENIED_TOOLS,
  HQ_INTAKE_LIGHT_SETTINGS
} from '../../../../shared/hq-intake-light'
import { chatRoleOfSession } from '../../../orca-plus/chat-roles/chat-role-env'
import { CLAUDE_DEFAULT_SETTING_SOURCES, claudeDiscoveryOptions } from './claude-discovery-options'
import { claudeInChromeDefaultArgs } from '../../configuration/claude-in-chrome-default'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import { claudeOwnServerNames } from '../../../bots/tools/bot-tools-claude'
import { forgetClaudeNeedsAuth } from '../../configuration/claude-needs-auth-cache'
import {
  deliverHostMcpServers,
  noteSessionIgnoresHostMcp
} from '../../../mcp-servers/session-host-mcp-delivery'
import { noteClaudeMcpConfigRefused } from '../../../mcp-servers/mcp-agent-problems'
import type { ClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import { withNativeChatVisualsEnv } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import {
  claudeLastLaunchedHome,
  claudeLaunchResumesTranscript
} from './claude-structured-launch-home'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { claudeSessionIdForOrcaSession } from '../lifecycle/claude-structured-session-id'
import {
  pendingAgentSessionRewindFork,
  type AgentSessionRewindFork
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'

import type {
  ClaudeStructuredInvocation,
  ClaudeStructuredLaunch,
  ClaudeStructuredSdkOptions
} from './claude-structured-launch-types'

export type {
  ClaudeStructuredLaunch,
  ClaudeStructuredSdkOptions
} from './claude-structured-launch-types'

export const CLAUDE_SESSION_STATE_EVENTS_ENV = 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS'

/** Replay acknowledgements require an explicit flag; the SDK supplies the other transport flags. */
export const CLAUDE_STRUCTURED_BASE_OPTIONS: ClaudeStructuredSdkOptions = {
  includePartialMessages: true,
  // Keep the SDK on Claude Code's own system-prompt contract.
  systemPrompt: { type: 'preset', preset: 'claude_code' },
  settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],
  supportedDialogKinds: [],
  // Orca stops background tasks one by one, so Claude's turn interrupt spares them.
  perTaskStopAffordance: true,
  extraArgs: { 'replay-user-messages': null }
}

export type ClaudeStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  resolveCommand?: ClaudeEnvDeps['resolveCommand']
  /** Explicit policy identifies the account for sign-in errors; use claudeStructuredAuthPolicyForSettings. */
  resolveAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  /** This host's setting for Claude's Artifact tool, read at each spawn; absent means off. */
  artifactTool?: () => boolean
  /** Host attachment store outside the workspace, granted to the agent at launch. */
  attachmentDirectory?: string
  /** Omit version-gated flags when support cannot be checked. */
  cliFlags?: Pick<ClaudeCliFlagSupport, 'check'>
  /** This host's setting for suggested next prompts, read at each spawn; absent means off. */
  promptSuggestions?: () => boolean
  /** This host's opt-in to background compaction, read at each spawn. */
  backgroundCompaction?: () => boolean
  /** Whether Claude wrote a transcript for this id; defaults to the transcript resolver. */
  hasTranscript?: (input: {
    providerSessionId: string
    claudeConfigDir: string
  }) => Promise<boolean>
  /** Custom build (hq-plus-room-mcp): tool rules the chat's room hides (`mcp__<server>`). */
  resolveDeniedTools?: (input: { sessionId: string; cwd: string }) => Promise<readonly string[]>
  /** Custom build (hq-intake-light): the chat starts without HQ_INTAKE_LIGHT_DENIED_TOOLS and Artifact. */
  intakeLight?: (sessionId: string) => boolean
}

// Custom build (hq-plus-room-mcp): a room's list only narrows a chat's tools, so a slow or failed
// read starts the chat with all of them rather than holding or failing its start.
const DENIED_TOOLS_TIMEOUT_MS = 2_000

async function readDeniedTools(
  resolve: ClaudeStructuredLaunchPartDeps['resolveDeniedTools'],
  input: { sessionId: string; cwd: string }
): Promise<string[] | null> {
  if (!resolve) {
    return []
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), DENIED_TOOLS_TIMEOUT_MS)
    })
    const denied = await Promise.race([resolve(input), timeout])
    if (!denied) {
      console.warn(
        `[claude-launch] hidden tools not read in ${DENIED_TOOLS_TIMEOUT_MS} ms; chat ${input.sessionId} starts full`
      )
    }
    return denied && [...denied]
  } catch (error) {
    console.warn(
      `[claude-launch] hidden tools not read; chat ${input.sessionId} starts full`,
      error
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Share binary/env resolution with catalog probes; inherited env drift heals on refresh. */
export async function resolveClaudeStructuredInvocation(
  deps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'>,
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  /** Already resolved by a caller that needed them earlier; read again otherwise. */
  resolvedSources?: ClaudeChildEnvSources,
  options?: Parameters<typeof claudeChildEnvAsync>[2]
): Promise<ClaudeStructuredInvocation> {
  const sources = resolvedSources ?? (await resolveClaudeChildEnvSources(deps))
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  const auth = await deps.resolveAuthPolicy()
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  // Preserve proxy credentials alongside ANTHROPIC_BASE_URL for every account.
  const env = await claudeChildEnvAsync(sources, decorateEnv, options)
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  return { command: sources.command, prefixArgs: sources.prefixArgs, env, account: auth.account }
}

export function claudeStructuredLaunchPart(
  deps: ClaudeStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return async (basis, identity) => {
    const { record } = basis
    const keptAccountHome = keptClaudeAgentAccountHome(record)
    const accountHome = keptAccountHome ?? requireLegacyAgentSessionAccountHome(record.accountHome)
    const router = getClaudeProfileRouter()
    const active = activeProviderContext(record)
    const head = active.head?.handle ?? null
    if (
      head &&
      (!identity.providerHandle ||
        agentSessionProviderHandleRoot(identity.providerHandle) !==
          agentSessionProviderHandleRoot(head))
    ) {
      throw new Error('claude durable resume identity changed before spawn')
    }
    const fork = pendingAgentSessionRewindFork(record.rewind, head?.nativeId)
    const providerSessionId = fork
      ? fork.sessionId
      : head
        ? head.nativeId
        : claudeSessionIdForOrcaSession(
            identity.sessionId,
            active.pendingClear ? record.providerContextBoundary?.operationId : undefined
          )
    const continuesChain = head?.nativeId === providerSessionId
    const cwd = await basis.launchDirectory()
    const deniedTools = readDeniedTools(deps.resolveDeniedTools, {
      sessionId: record.sessionId,
      cwd
    })
    const envDeps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'> = {
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      resolveEnv: () => basis.launchEnv(),
      resolveInheritedEnv: basis.baseEnvironment,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: () => cwd,
      resolveAuthPolicy: deps.resolveAuthPolicy
    }
    const sources = await resolveClaudeChildEnvSources(envDeps)
    const followDesktopSelection =
      !keptAccountHome && (await followsDesktopClaudeSelection(sources.overlay))
    const bound = basis.targetAccount
      ? await prepareClaudeTarget(router, basis, sources, !!keptAccountHome, followDesktopSelection)
      : undefined
    const probeLaunch = await claudeAccountProbe(
      sources,
      cwd,
      router,
      accountHome.path,
      followDesktopSelection,
      bound
    )
    const launchFlags = resolveClaudeLaunchFlags(
      { ...deps, prepareVisuals: basis.visuals },
      record.sessionId,
      probeLaunch
    )
    const launchArgs = await deps.resolveLaunchArgs()
    const flags = await launchFlags
    const { thinkingDisplayArgs, visuals, promptSuggestions, refused } = flags
    noteClaudeMcpConfigRefused(refused.mcpConfig)
    // Refused, Orca's servers go nowhere this launch, so no list edit is this chat's.
    noteSessionIgnoresHostMcp(basis.record.sessionId, refused.mcpConfig)
    const linked = await basis.linkedSkills()
    const discovery = claudeDiscoveryOptions({
      configuredArgs: launchArgs,
      ...(deps.attachmentDirectory ? { attachmentDirectory: deps.attachmentDirectory } : {}),
      visuals: visuals && {
        pluginDir: visuals.pluginDir,
        scratchDirectory: visuals.visuals.folder
      },
      linkedRoot: linked.root
    })
    const permission = claudeStructuredPermissionOptions(basis.permissionMode ?? 'ask')
    // --resume fails without a transcript; --session-id collides with an existing one.
    const leafUuid = head && continuesChain ? claudeProviderHandleLeafUuid(head) : null
    // Each start appends a resume, so what began the conversation is the link before them.
    const origin = active.handleChain.findLast((link) => link.origin !== 'resumed')?.origin
    const { hasTranscript } = deps
    const launchedHome = claudeLastLaunchedHome(record)
    const resumeCheck = {
      router,
      recordHome: accountHome.path,
      ...(launchedHome ? { launchedHome } : {}),
      cwd,
      hasTranscript,
      followDesktopSelection
    }
    const resumes = (claudeConfigDir: string): Promise<boolean> =>
      claudeLaunchResumesTranscript({
        ...resumeCheck,
        leafUuid,
        adopted: continuesChain && origin === 'adopted',
        providerSessionId,
        claudeConfigDir,
        cwdBucketOnly: head === null && !active.pendingClear,
        ephemeral: basis.readOnly !== null
      })
    // Fixed homes can be checked before the final account-routing recheck.
    const resumedWithoutRouter =
      router || followDesktopSelection ? undefined : await resumes(accountHome.path)
    // Resolve auth after awaited launch preparation; account routing is rechecked below.
    // Claude's agent runs under the terminal daemon wherever it can.
    const tools = await basis.toolServers(true)
    const {
      command,
      prefixArgs,
      env: invocationEnv
    } = await resolveClaudeStructuredInvocation(
      envDeps,
      (base) =>
        withNativeChatVisualsEnv(
          {
            ...withClaudeArtifactChoice(base, sources.overlay, deps.artifactTool?.() ?? false),
            // The turn translator relies on Claude's authoritative idle frame when no result arrives.
            [CLAUDE_SESSION_STATE_EVENTS_ENV]: '1',
            CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP:
              base.CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP ?? '1'
          },
          visuals?.visuals ?? null
        ),
      sources,
      { runtimeOnPath: false }
    )
    const baseEnv = bound ? claudeTargetEnv(invocationEnv, bound) : invocationEnv
    const accountRecipe =
      bound ??
      (await prepareClaudeLaunchAccount(router, baseEnv, accountHome.path, followDesktopSelection))
    const launchHome = accountRecipe.home
    // Read the config of the account directory the spawn pins, as session acquisition does.
    const launchEnv = { ...baseEnv, ...claudeConfigDirEnvPatch(launchHome, { env: baseEnv }) }
    const chromeArgs = await claudeInChromeDefaultArgs(launchEnv, [...prefixArgs, ...launchArgs])
    const resumesTranscript = resumedWithoutRouter ?? (await resumes(launchHome))
    const denied = await deniedTools
    const extraArgs = {
      ...discovery.extraArgs,
      ...CLAUDE_STRUCTURED_BASE_OPTIONS.extraArgs,
      ...permission.extraArgs,
      ...thinkingDisplayArgs,
      ...chromeArgs
    }
    // Custom build (hq-intake-light): all of it or none, so a list that was not read means a full chat.
    const intakeLight =
      denied !== null &&
      (deps.intakeLight?.(record.sessionId) ?? false) &&
      !operatorSettingsKept(record.sessionId, sources.configuredProgram, prefixArgs, extraArgs)
    const disallowedTools = [
      ...new Set([...(denied ?? []), ...(intakeLight ? HQ_INTAKE_LIGHT_DENIED_TOOLS : [])])
    ]
    // Custom build (context-diet T1): no Artifact tool for worker, review and sub-lead chats. An agent
    // argument that already carries --settings stays intact, as for Fast mode.
    const launchSettings = intakeLight
      ? HQ_INTAKE_LIGHT_SETTINGS
      : claudeArtifactSettingsForRole(chatRoleOfSession(record.sessionId))
    if (fork?.throughEntryId && !resumesTranscript) {
      // Fork sources must pass the same account-history check as resumes.
      await claudeLaunchResumesTranscript({
        ...resumeCheck,
        leafUuid: fork.throughEntryId,
        providerSessionId: fork.sourceSessionId,
        claudeConfigDir: launchHome
      })
    }
    // Refused, no host server reaches Claude, so none is recorded as Orca's or leaks its token.
    const offered = refused.mcpConfig ? tools.beside(tools.hostNames).tools : tools
    // The host list's servers the launch account's own Claude config doesn't already name.
    const delivered = await deliverHostMcpServers(record.sessionId, 'Claude Code', offered, () =>
      claudeOwnServerNames(launchEnv.CLAUDE_CONFIG_DIR?.trim() || null, cwd)
    )
    if (!refused.mcpConfig) {
      void forgetClaudeNeedsAuth(
        launchHome,
        delivered.servers.map((server) => server.name)
      )
    }
    return {
      launch: {
        pathToClaudeCodeExecutable: command,
        prefixArgs,
        account: accountRecipe.route === 'managed' ? 'managed' : 'system',
        accountRecipe,
        options: {
          ...CLAUDE_STRUCTURED_BASE_OPTIONS,
          ...permission,
          ...discovery,
          ...(await claudeBotSessionOptions(basis, linked, delivered, flags)),
          ...(promptSuggestions ? { promptSuggestions } : {}),
          ...(disallowedTools.length ? { disallowedTools } : {}),
          ...(launchSettings && !Object.hasOwn(extraArgs, 'settings')
            ? { settings: launchSettings }
            : {}),
          extraArgs,
          // Claude owns where a resumed conversation continues; the stored leaf is Orca's bookkeeping.
          ...(resumesTranscript
            ? { resume: providerSessionId }
            : { sessionId: providerSessionId, ...(fork ? claudeRewindForkOptions(fork) : {}) })
        },
        claudeConfigDir: launchHome,
        providerSessionId,
        resumeLeafUuid: resumesTranscript ? leafUuid : null,
        resumesTranscript,
        cliFlag: async (flag, ...budget) =>
          deps.cliFlags ? deps.cliFlags.check(flag, probeLaunch, ...budget) : 'unknown',
        continuesChain,
        readOnly: basis.readOnly,
        ...(deps.backgroundCompaction !== undefined
          ? { backgroundCompaction: deps.backgroundCompaction() }
          : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(delivered.appBound ? { appBoundGrants: true as const } : {}),
        ...(sources.configuredProgram ? { configuredProgram: sources.configuredProgram } : {}),
        ...(fork && head && !continuesChain
          ? { forkedFromKey: agentSessionProviderHandleKey(head) }
          : {})
      },
      env: withSessionMcpToolsEnv(baseEnv, delivered),
      configDir: launchHome,
      inheritedEnvToDelete: refused.envToDelete,
      // The agent runtime follows Orca's CLI directory on PATH so another orca cannot shadow it.
      cliRuntimeCommand: command
    }
  }
}

/** Claude reads only the last `--settings`, so a light chat's would drop the operator's own rules. A
 *  configured command may be a wrapper that adds its own unseen, so any such command counts. */
function operatorSettingsKept(
  sessionId: string,
  configuredProgram: string | undefined,
  prefixArgs: readonly string[],
  extraArgs: Readonly<Record<string, unknown>>
): boolean {
  const own =
    !!configuredProgram ||
    Object.hasOwn(extraArgs, 'settings') ||
    prefixArgs.some((arg) => arg === '--settings' || arg.startsWith('--settings='))
  if (own) {
    console.warn(
      `[hq-intake-light] Claude has its own command or --settings; chat ${sessionId} starts full`
    )
  }
  return own
}

/** Until Claude writes the rewind's session, each launch forks it from the kept conversation. */
function claudeRewindForkOptions(
  fork: AgentSessionRewindFork
): Pick<ClaudeStructuredSdkOptions, 'resume' | 'resumeSessionAt' | 'forkSession'> {
  return fork.throughEntryId
    ? { resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }
    : {}
}
