import type { AgentLaunchInputViews } from '../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type { LinkedWorkItemContext } from '@/lib/work-items/linked-work-item-context'
import type { TaskProvider } from '../../../../../../shared/work-items/task-providers'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../../shared/workspace/creation/workspace-source'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentSessionLaunchRequest } from '../../../agent-session/launch/routing/agent-session-launch-plan'

export type DirectWorkItemLaunchInputs = AgentLaunchInputViews &
  Pick<AgentSessionLaunchRequest, 'requestedSurface' | 'preferredSurface'> & {
    actionAgentArgs?: string
  }
import type { PersistedNativeChatSessionOptions } from '../../../../../../shared/native-chat/input/native-chat-session-options'

export type LaunchableWorkItem = {
  provider?: TaskProvider
  title: string
  url: string
  type: 'issue' | 'pr' | 'mr'
  number: number | null
  repoId?: string
  branchName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  pasteContent?: string
  linearIdentifier?: string
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  linkedContext?: LinkedWorkItemContext
}

export type LaunchWorkItemDirectArgs = {
  /** Only the HQ scout's host-checked first turn. Never transfer its prompt to the generic launcher. */
  hqScoutHandoff?: {
    current: () => Promise<boolean>
    submit: (worktreeId: string, prompt: string) => Promise<boolean>
  }
  /** Custom build (T23): false — a night run starts it, not the owner. */
  byOwner?: false
  signal?: AbortSignal
  onCreateAccepted?: () => void
  onFailureNotified?: () => void
  onSetupRequired?: () => void
  item: LaunchableWorkItem
  repoId: string
  openModalFallback: () => void
  baseBranch?: string
  launchSource: LaunchSource
  telemetrySource?: WorkspaceCreateTelemetrySource
  agentLaunchPreferences?: AgentLaunchPreferences
  agentOverride?: TuiAgent
  agentArgs?: string | null
  actionAgentArgs?: string
  /** The saved choice for `agentOverride`; a chat seeds it and a terminal applies it as flags. */
  sessionOptions?: Readonly<Record<string, string>>
  chatSessionOptions?: Readonly<Record<string, string>>
  resolveLaunchInputs?: (agent: TuiAgent) => DirectWorkItemLaunchInputs
  /** On terminals, a flag `agentArgs` sets itself wins over the inherited saved choice. */
  sessionOptionsYieldToAgentArgs?: true
  resolveAgentArgs?: (agent: TuiAgent) => string | null | undefined
  resolveSessionOptions?: (agent: TuiAgent) => Readonly<Record<string, string>> | undefined
  /** For `agentOverride`: a picked surface and host, or a saved replay's terminal. */
  launchChoice?: Pick<AgentLaunchChoice, 'requestedSurface' | 'executionHostId'> &
    Pick<AgentSessionLaunchRequest, 'preferredSurface'>
  promptDelivery?: 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
  /** Custom build (hq-triage): chat model/effort for this launch instead of the user's defaults. */
  nativeChatSessionOptions?: PersistedNativeChatSessionOptions
}
