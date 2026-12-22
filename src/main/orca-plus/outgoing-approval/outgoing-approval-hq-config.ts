// Custom build (outgoing-approval): the HQ files the gate reads beside its own database — the Slack
// scout's config (projects whose previews pass) and autonomy.yaml (server work that needs no card) —
// refreshed every minute. Split from register-outgoing-approval.ts (HX T2c) to keep that file in budget.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HQ_SLACK_SCOUT_CONFIG_FILE, HQ_SLACK_SCOUT_DIR } from '../../../shared/hq-slack-scout'
import { HQ_AUTONOMY_FILE, parseHqRemoteNoApprove } from '../../../shared/hq-autonomy'
import { setPushBranchReader } from '../../../shared/outgoing-approval/outgoing-git-push-rules'
import { setRemoteNoApprove } from '../../../shared/outgoing-approval/outgoing-remote-own-rules'
import {
  parseOwnerPreviewProjects,
  setOwnerPreviewProjects
} from '../../../shared/outgoing-approval/outgoing-owner-telegram-rules'

import { setScriptReader } from '../../../shared/outgoing-approval/outgoing-fed-script'
import { branchCheckedOutIn } from './outgoing-push-branch'
import { scriptTextAt } from './outgoing-script-text'

let hqPath: () => string | null = () => null

/** Custom build (outgoing-approval-target): where the Slack scout's files are, for naming DMs. */
const HQ_CONFIG_REFRESH_MS = 60_000

function refreshOwnerPreviewProjects(): void {
  const root = hqPath()
  let config = ''
  try {
    config = root
      ? readFileSync(join(root, HQ_SLACK_SCOUT_DIR, HQ_SLACK_SCOUT_CONFIG_FILE), 'utf8')
      : ''
  } catch {
    // No HQ config: no project previews pass without a card.
  }
  setOwnerPreviewProjects(parseOwnerPreviewProjects(config))
}

/** Custom build (remote-own-work, plan 15.17): the owner's own server work that needs no card. */
function refreshRemoteNoApprove(): void {
  const root = hqPath()
  let text: string | null = null
  try {
    text = root ? readFileSync(join(root, HQ_AUTONOMY_FILE), 'utf8') : null
  } catch {
    // No autonomy.yaml: every server delete keeps its card.
  }
  setRemoteNoApprove(parseHqRemoteNoApprove(text))
}

export function bindOutgoingApprovalHqPath(read: () => string | null): void {
  hqPath = read
  setPushBranchReader(branchCheckedOutIn)
  setScriptReader(scriptTextAt)
  const refresh = (): void => {
    refreshOwnerPreviewProjects()
    refreshRemoteNoApprove()
  }
  refresh()
  setInterval(refresh, HQ_CONFIG_REFRESH_MS).unref?.()
}

/** The HQ folder, or null before Orca+ knows it. */
export function outgoingApprovalHqPath(): string | null {
  return hqPath()
}
