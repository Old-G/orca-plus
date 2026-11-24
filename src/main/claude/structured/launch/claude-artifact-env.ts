import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import type { HqChatRole } from '../../../../shared/hq-chat-role'

const CLAUDE_ARTIFACT_ENV = 'CLAUDE_CODE_ARTIFACT'

// Chats get Claude's Artifact tools unless told otherwise, so off is sent too. Only the user's
// per-agent environment outranks the setting: an inherited value can be a parent chat's own.
export function withClaudeArtifactChoice(
  env: Record<string, string>,
  configured: Readonly<Record<string, string>> | undefined,
  enabled: boolean,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return readEnvironmentVariable(configured ?? {}, CLAUDE_ARTIFACT_ENV, platform) !== undefined
    ? env
    : overlayEnvironmentVariables(env, { [CLAUDE_ARTIFACT_ENV]: enabled ? '1' : '0' }, platform)
}

// Custom build (context-diet T1, owner 25.11): the Artifact tool and its instructions cost ~12k tokens
// on every call, and only a lead or a chat the owner talks to publishes pages. A worker, review or
// sub-lead chat starts with CLAUDE_CODE_ARTIFACT=0 in --settings: settings.json `env` beats a process
// variable, so the process env above cannot do this.
const ARTIFACT_OFF_ROLES: readonly HqChatRole[] = ['worker', 'review', 'sublead']

export function claudeArtifactSettingsForRole(
  role: HqChatRole | null
): { env: Record<string, string> } | null {
  return role && ARTIFACT_OFF_ROLES.includes(role) ? { env: { [CLAUDE_ARTIFACT_ENV]: '0' } } : null
}
