// Custom build (hq-intake-light, owner 25.12): a chat Orca+ opens in the HQ workspace for an incoming
// message can start lighter: without tools such chats never called (62 chats, 22–25.12), Claude's
// Artifact tool and the PR review plugin — about 20k tokens of ~72k. `full` (default) changes nothing.
// Its own mark, not a chat role: a role is passed to hooks as ORCA_CHAT_ROLE and changes what they do.

export type HqIntakeStart = 'full' | 'light'

/** The launch option that marks the chat; sent by Orca+ itself, only while the switch is on. */
export const HQ_INTAKE_CHAT_SESSION_OPTION = 'orcaIntakeChat'

export const HQ_INTAKE_LIGHT_DENIED_TOOLS: readonly string[] = [
  'Workflow',
  'ReportFindings',
  'ListAgents',
  'AskUserQuestion',
  'Agent'
]

/** Claude `--settings` of a light chat. `enabledPlugins` merges by key: every other plugin stays. */
export const HQ_INTAKE_LIGHT_SETTINGS = {
  env: { CLAUDE_CODE_ARTIFACT: '0' },
  enabledPlugins: { 'pr-review-toolkit@claude-plugins-official': false }
}

export function hqIntakeStart(
  settings: { hqIntakeStart?: unknown } | null | undefined
): HqIntakeStart {
  return settings?.hqIntakeStart === 'light' ? 'light' : 'full'
}
