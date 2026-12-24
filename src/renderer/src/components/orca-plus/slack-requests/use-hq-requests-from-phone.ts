// Custom build (hq-mobile): what the paired phone presses runs here, the same as the bell's buttons —
// Do / Just reply on a request, a bell item's button, decisions on a report — because that code lives
// in this window. So does bringing back a closed chat that `orca chat send` is writing to.
import { useEffect } from 'react'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import { HQ_SLACK_REQUEST_ACTION } from '../../../../../shared/hq-slack-request-bell'
import { HQ_PLUS_HANDOFF_KEEP } from '../../../../../shared/hq-plus-card-offer'
import {
  HQ_WAITING_REPLY_ACTION,
  HQ_WAITING_REPLY_KIND
} from '../../../../../shared/hq-waiting-reply-bell'
import { PULSE_BELL_KIND, readHandoffBellOfferId } from '../../../../../shared/pulse-bell'
import { launchClaudeHandoffOffer } from '@/app-shell/use-claude-handoff-offers'
import { runPulseBellAction } from '../pulse-bell/pulse-bell-actions'
import { runHqSlackRequestAction } from './hq-slack-request-actions'
import { HQ_REPORT_FOLDERS } from '../../../../../shared/hq-reports'
import { useAppStore } from '@/store'
import { askHq, startHqReportDecisions } from '../hq/hq-ask-chat'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { openHqRouteChat } from '../pulse-bell/hq-route-reopen'

const warn = (error: unknown): void =>
  console.warn('[hq-mobile] request from the phone failed:', error)

export async function runBellAction(itemId: string, actionId: string): Promise<void> {
  const item = (await window.api.pulseBell.list()).find((entry) => entry.id === itemId)
  // Why: approvals stay on the Mac; the Mac's RPC refuses them too, this is the second lock.
  if (!item || item.kind === OUTGOING_APPROVAL_BELL_KIND) {
    return
  }
  // Why these two: HQ+ offers them itself, so no bell item lists them.
  if (actionId === HQ_PLUS_HANDOFF_KEEP) {
    const offerId =
      item.kind === PULSE_BELL_KIND.handoff ? readHandoffBellOfferId(item.refId) : null
    return offerId ? launchClaudeHandoffOffer(offerId, true) : undefined
  }
  const closes = actionId === HQ_WAITING_REPLY_ACTION.close && item.kind === HQ_WAITING_REPLY_KIND
  if (closes || item.actions.some((action) => action.id === actionId)) {
    await runPulseBellAction(item, actionId)
  }
}

/** Custom build (hq-reports): decisions sent from the phone's Reports page start their HQ chat here. */
export async function runReportDecisions(path: string, text: string): Promise<void> {
  const folder = HQ_REPORT_FOLDERS.find((entry) => path.startsWith(`${entry}/`))
  const state = useAppStore.getState()
  const worktreeId = findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  if (!folder || !worktreeId) {
    return
  }
  const result = await startHqReportDecisions(worktreeId, { path, folder }, text)
  if (!result.ok) {
    return warn(result.message)
  }
  // Why here and not on the phone: only this window knows the words reached a chat; else the card returns.
  const item = (await window.api.pulseBell.list()).find(
    (entry) => entry.kind === 'hq-report' && entry.refId === path && !entry.doneAt
  )
  if (item) {
    await window.api.pulseBell.markDone(item.id, 'review')
  }
}

/** Custom build (hq-plus-phone): «Write to HQ» on the phone asks the Ask HQ chat here. */
async function askHqFromPhone(text: string): Promise<void> {
  const state = useAppStore.getState()
  const worktreeId = findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  if (!worktreeId) {
    return
  }
  const result = await askHq(worktreeId, text)
  if (!result.ok) {
    warn(result.message)
  }
}

export function useHqRequestsFromPhone(): void {
  useEffect(() => {
    const offRequest = window.api.hqProjects.onRunRequest?.(({ id, action }) => {
      const actionId = action === 'do' ? HQ_SLACK_REQUEST_ACTION.do : HQ_SLACK_REQUEST_ACTION.answer
      void runHqSlackRequestAction(id, actionId).catch(warn)
    })
    const offBell = window.api.hqProjects.onRunBellAction?.(({ itemId, actionId }) => {
      void runBellAction(itemId, actionId).catch(warn)
    })
    const offReport = window.api.hqProjects.onRunReportDecisions?.(({ path, text }) => {
      void runReportDecisions(path, text).catch(warn)
    })
    const offAsk = window.api.hqProjects.onAskHq?.(({ text }) => {
      void askHqFromPhone(text).catch(warn)
    })
    // Custom build (hq-plus-reports)
    const offReopen = window.api.hqProjects.onReopenChat?.((chat) => {
      // Why: HQ+ brings back a chat another chat wrote to — to the list only (T6): no one asked
      // the owner to look at it.
      void openHqRouteChat(chat, { show: false }).catch(warn)
    })
    return () => {
      offRequest?.()
      offBell?.()
      offReport?.()
      offAsk?.()
      offReopen?.()
    }
  }, [])
}
