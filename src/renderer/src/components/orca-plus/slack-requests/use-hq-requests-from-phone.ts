// Custom build (hq-mobile): what the paired phone presses runs here, the same as the bell's buttons —
// Do / Just reply on a request, a bell item's button, decisions on a report — because that code lives
// in this window. So does bringing back a closed chat that `orca chat send` is writing to.
import { useEffect } from 'react'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import { HQ_SLACK_REQUEST_ACTION } from '../../../../../shared/hq-slack-request-bell'
import {
  HQ_PLUS_HANDOFF_KEEP,
  HQ_PLUS_OPEN_CHAT_ACTIONS,
  HQ_PLUS_TO_CHAT
} from '../../../../../shared/hq-plus-card-offer'
import {
  HQ_WAITING_REPLY_ACTION,
  HQ_WAITING_REPLY_KIND
} from '../../../../../shared/hq-waiting-reply-bell'
import {
  PULSE_BELL_ACTION,
  PULSE_BELL_KIND,
  readHandoffBellOfferId
} from '../../../../../shared/pulse-bell'
import type { HqDesktopPress } from '../../../../../shared/rpc-contract/hq-projects-params'
import { launchClaudeHandoffOffer } from '@/app-shell/use-claude-handoff-offers'
import { openPulseBellItemTarget, runPulseBellAction } from '../pulse-bell/pulse-bell-actions'
import { runHqSlackRequestAction } from './hq-slack-request-actions'
import { HQ_REPORT_FOLDERS } from '../../../../../shared/hq-reports'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { askHq, startHqReportDecisions } from '../hq/hq-ask-chat'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { answerHqCardOnce } from '../hq-plus/hq-card-settling'
import { openHqRouteChat } from '../pulse-bell/hq-route-reopen'

const warn = (error: unknown): void =>
  console.warn('[hq-mobile] request from the phone failed:', error)

/** Time for the phone to hear the restart was taken: the app that answers it goes down with it. */
const RELAUNCH_DELAY_MS = 1_500

/** Resolves with why the press did not go through, or null. */
export async function runBellAction(itemId: string, actionId: string): Promise<string | null> {
  const item = (await window.api.pulseBell.list()).find((entry) => entry.id === itemId)
  if (!item) {
    return translate('auto.hqPhonePress.gone', 'This card is already closed.')
  }
  // Why: approvals stay on the Mac; the Mac's RPC refuses them too, this is the second lock.
  if (item.kind === OUTGOING_APPROVAL_BELL_KIND) {
    return translate('auto.hqPhonePress.approve', 'Approve this on your Mac.')
  }
  const noButton = translate('auto.hqPhonePress.noButton', 'This card has no such button now.')
  if (actionId === HQ_PLUS_TO_CHAT) {
    const opens = item.actions.some((action) => HQ_PLUS_OPEN_CHAT_ACTIONS.has(action.id))
    return opens && openPulseBellItemTarget(item)
      ? null
      : translate('auto.hqPhonePress.noChat', 'This card has no chat to open on the Mac.')
  }
  // Why these two: HQ+ offers them itself, so no bell item lists them.
  if (actionId === HQ_PLUS_HANDOFF_KEEP) {
    const offerId =
      item.kind === PULSE_BELL_KIND.handoff ? readHandoffBellOfferId(item.refId) : null
    return offerId ? launchClaudeHandoffOffer(offerId, true) : noButton
  }
  const closes = actionId === HQ_WAITING_REPLY_ACTION.close && item.kind === HQ_WAITING_REPLY_KIND
  if (!closes && !item.actions.some((action) => action.id === actionId)) {
    return noButton
  }
  if (item.kind === PULSE_BELL_KIND.keychainLockout && actionId === PULSE_BELL_ACTION.restart) {
    setTimeout(() => void runPulseBellAction(item, actionId).catch(warn), RELAUNCH_DELAY_MS)
    return null
  }
  let reason = translate(
    'auto.hqPhonePress.notThrough',
    'It did not go through. Look at this card on the Mac.'
  )
  const went = await runPulseBellAction(item, actionId, {
    say: (why) => {
      reason = why
    }
  })
  return went ? null : reason
}

/** Custom build (hq-phone-press): one press the phone made, under the same lock as the card here. */
export async function runPhonePress({
  key,
  press
}: {
  key: string
  press: HqDesktopPress
}): Promise<string | null> {
  if (press.kind === 'card') {
    // Why loaded here: only a press needs the cards' code, and this hook starts with the app.
    const { runPhoneCardPress } = await import('../hq-plus/hq-plus-phone-press')
    return runPhoneCardPress(press)
  }
  const result = await answerHqCardOnce(key, async () => {
    const error =
      press.kind === 'bell'
        ? await runBellAction(press.itemId, press.actionId)
        : await runReportDecisions(press.path, press.text)
    return error === null ? { ok: true } : { ok: false, message: error }
  })
  return result.ok ? null : result.message
}

/** Custom build (hq-reports): decisions sent from the phone's Reports page start their HQ chat here;
 *  resolves with why they did not reach it, or null. */
export async function runReportDecisions(path: string, text: string): Promise<string | null> {
  // Why the last folder: a workspace's report sits under `workspaces/<slug>/`.
  const folder = HQ_REPORT_FOLDERS.find((entry) => entry === path.split('/').at(-2))
  const state = useAppStore.getState()
  const worktreeId = findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  if (!folder) {
    return 'Not an HQ report.'
  }
  if (!worktreeId) {
    return translate('auto.hq.reports.noHq', 'Add the HQ folder as a project to send decisions.')
  }
  const result = await startHqReportDecisions(worktreeId, { path, folder }, text)
  if (!result.ok) {
    return result.message
  }
  if ((await result.delivered) !== true) {
    return 'The new chat has not confirmed it got your decisions. Check it on the Mac before you send them again.'
  }
  // Why caught: the chat has the words; a failed mark told as a failure would have them sent twice.
  await closeReportCard(path).catch(warn)
  return null
}

async function closeReportCard(path: string): Promise<void> {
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
    const { onPress } = window.api.hqProjects
    const offPress = onPress?.(runPhonePress)
    // Why: this screen may run in an app installed before `onPress`, which still sends these.
    const offBell = onPress
      ? undefined
      : window.api.hqProjects.onRunBellAction?.(({ itemId, actionId }) => {
          void runBellAction(itemId, actionId).catch(warn)
        })
    const offReport = onPress
      ? undefined
      : window.api.hqProjects.onRunReportDecisions?.(({ path, text }) =>
          runReportDecisions(path, text)
        )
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
      offPress?.()
      offBell?.()
      offReport?.()
      offAsk?.()
      offReopen?.()
    }
  }, [])
}
