import { readFileSync } from 'node:fs'

/** The file an unattended delete is allowed by, as its last check saw it. */
export type AgentSessionForgetRule = { file: string; text: string }

export function readAgentSessionForgetRule(file: string): AgentSessionForgetRule | null {
  try {
    return { file, text: readFileSync(file, 'utf8') }
  } catch {
    return null
  }
}

/** Asked by the writer inside the deletion's transaction: the request may have waited since the check. */
export const agentSessionForgetRuleStands = (rule: AgentSessionForgetRule): boolean =>
  readAgentSessionForgetRule(rule.file)?.text === rule.text
