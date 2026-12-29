// Custom build (pulse-bell): what each button of a bell item does. Unknown kinds only close.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { toast } from 'sonner'
import {
  PULSE_BELL_ACTION,
  PULSE_BELL_KIND,
  readContinueOnSubscriptionAction,
  readHandoffBellOfferId,
  readPulseBellPaneRef,
  readPulseBellSessionId
} from '../../../../../shared/pulse-bell'
import {
  HQ_BRIEFING_KIND,
  HQ_BRIEFING_OPEN_ACTION,
  HQ_BRIEFING_TAB,
  HQ_DEFERRED_KIND,
  HQ_DEFERRED_TAB
} from '../../../../../shared/hq-morning-briefing'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../../../../shared/hq-slack-request-bell'
import { launchClaudeHandoffOffer } from '@/app-shell/use-claude-handoff-offers'
import { switchClaudeAccountTo } from '@/app-shell/use-claude-limit-guard'
import { translate } from '@/i18n/i18n'
import type { HqCardTarget } from '../hq/hq-card-request'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { openHqScreen } from '../hq/hq-view'
import { hqPlusHasRouterPage } from '../hq-plus/hq-plus-router'
import { requestHqReport } from '../hq/hq-report-target'
import { HQ_REPORT_BELL_KIND, HQ_REPORT_OPEN_ACTION } from '../../../../../shared/hq-reports'
import { HQ_PROMISE_DUE_KIND, HQ_PROMISE_OPEN_ACTION } from '../../../../../shared/hq-promises'
import {
  HQ_SLACK_DIGEST_KIND,
  HQ_SLACK_DIGEST_OPEN_ACTION
} from '../../../../../shared/hq-slack-digest'
import { runHqSlackRequestAction } from '../slack-requests/hq-slack-request-actions'
import { HQ_REMIND_ACTION, HQ_REMIND_KIND } from '../../../../../shared/hq-remind'
import { startHqRemind } from '../hq/hq-remind-chat'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import {
  openHqWaitingReplyChat,
  runHqWaitingReplyAction,
  type HqReplyPlace
} from './hq-waiting-reply-actions'
import { HQ_INTAKE_KIND } from '../../../../../shared/hq-slack-intake'
import { showHqIntakeCard } from './hq-intake-toasts'
import { openPane, paneRefTabId } from './pulse-bell-pane'

export { openPane }

const cardOf = (item: PulseInboxItem): HqCardTarget => ({ inbox: (row) => row.id === item.id })

/** Custom build (hq-reports): HQ's Reports page on this report. */
function openHqReport(path: string): void {
  requestHqReport(path)
  openHqScreen('reports')
}

/** Where a bell item leads, without answering it; a tap on its phone push opens the same place. */
export function openPulseBellItemTarget(item: PulseInboxItem): boolean {
  if (isIncomingReview(item)) {
    openHqScreen('approve', cardOf(item))
    return true
  }
  if (item.kind === PULSE_BELL_KIND.agentWaiting || item.kind === PULSE_BELL_KIND.agentFinished) {
    const ref = readPulseBellPaneRef(item.refId)
    if (ref) {
      openPane(ref)
      return true
    }
  }
  if (item.kind === HQ_BRIEFING_KIND) {
    openHqScreen(HQ_BRIEFING_TAB)
    return true
  }
  if (item.kind === HQ_DEFERRED_KIND) {
    openHqScreen(HQ_DEFERRED_TAB)
    return true
  }
  if (item.kind === HQ_SLACK_REQUEST_BELL_KIND) {
    openHqScreen('today', cardOf(item))
    return true
  }
  if (item.kind === HQ_SLACK_DIGEST_KIND) {
    openHqScreen('today')
    return true
  }
  // Custom build (hq-promises): a promise due soon leads to Notes, where it sits under «on me».
  if (item.kind === HQ_PROMISE_DUE_KIND || item.kind === HQ_REMIND_KIND) {
    openHqScreen('waiting', item.refId ? { noteId: item.refId } : undefined)
    return true
  }
  if (item.kind === HQ_REPORT_BELL_KIND && item.refId) {
    openHqReport(item.refId)
    return true
  }
  if (item.kind === HQ_INTAKE_KIND) {
    return showHqIntakeCard(item)
  }
  const waitingReply =
    item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  if (waitingReply?.sessionId && waitingReply.worktreeId) {
    void openHqWaitingReplyChat(waitingReply)
    return true
  }
  // Why: an answer left to the owner has its card on the Router page where there is one.
  if (
    waitingReply &&
    !(waitingReply.byHand && hqPlusHasRouterPage('board', isWebClientLocation()))
  ) {
    openHqScreen('today', cardOf(item))
    return true
  }
  return false
}

/** The user opened this chat in HQ, so its finish toast and bell item close as Open would. */
export async function closeFinishedPulseBellItemsForHqChat(
  worktreeId: string,
  tabId: string
): Promise<void> {
  const items = await window.api.pulseBell.list()
  const opened = items.filter((item) => {
    const ref =
      item.kind === PULSE_BELL_KIND.agentFinished ? readPulseBellPaneRef(item.refId) : null
    return !!ref && ref.worktreeId === worktreeId && paneRefTabId(ref) === tabId
  })
  await Promise.all(
    opened.map((item) => window.api.pulseBell.markDone(item.id, PULSE_BELL_ACTION.open))
  )
}

/** Runs the button, then closes the item unless its producer closes it on its own. Custom build
 *  (hq-plus-instant): false when the action did not go through, so HQ+ brings back a card it closed on
 *  the click and the phone is told. */
export async function runPulseBellAction(
  item: PulseInboxItem,
  actionId: string,
  /** The card that asks: it shows why a person's answer was not passed, instead of a toast. */
  place?: HqReplyPlace
): Promise<boolean> {
  if (isIncomingReview(item)) {
    openHqScreen('approve', cardOf(item))
    return false
  }
  const slackRequest =
    item.kind === HQ_SLACK_REQUEST_BELL_KIND ? readHqSlackRequestRef(item.refId) : null
  if (slackRequest) {
    const went = await runHqSlackRequestAction(slackRequest.id, actionId)
    // Why: the item closes once HQ records the decision; Edit is not one, and a failure keeps it.
    await window.api.pulseBell.markRead([item.id])
    return went
  }
  // Custom build (hq-slack-intake): the bell's «To work» brings the card back; it closes on a decision.
  if (item.kind === HQ_INTAKE_KIND) {
    showHqIntakeCard(item)
    return true
  }
  // Custom build (hq-reply-approve): Pass and Skip close the item through main; Open only reads it.
  const waitingReply =
    item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  if (waitingReply) {
    const went = await runHqWaitingReplyAction(waitingReply, actionId, place)
    await window.api.pulseBell.markRead([item.id])
    return went
  }
  const handoffOfferId =
    item.kind === PULSE_BELL_KIND.handoff ? readHandoffBellOfferId(item.refId) : null
  if (handoffOfferId) {
    if (actionId === PULSE_BELL_ACTION.launch) {
      const failure = await launchClaudeHandoffOffer(handoffOfferId)
      if (failure) {
        place?.say(failure)
      }
      return !failure
    }
    if (actionId === PULSE_BELL_ACTION.dismiss) {
      await window.api.claudeHandoff.dismiss(handoffOfferId)
      return true
    }
  }
  // Custom build (keychain-lockout, T6): only a restart reopens the keys; the card stays until the new
  // run opens them (its check clears it), so a restart that does not happen leaves it up.
  if (item.kind === PULSE_BELL_KIND.keychainLockout && actionId === PULSE_BELL_ACTION.restart) {
    await window.api.app.relaunch()
    return true
  }
  if (item.kind === PULSE_BELL_KIND.agentWaiting && actionId === PULSE_BELL_ACTION.open) {
    const ref = readPulseBellPaneRef(item.refId)
    if (ref) {
      openPane(ref)
    }
    // Why: the item closes itself when the agent stops waiting; opening is not answering.
    await window.api.pulseBell.markRead([item.id])
    return true
  }
  if (item.kind === HQ_BRIEFING_KIND && actionId === HQ_BRIEFING_OPEN_ACTION) {
    openHqScreen(HQ_BRIEFING_TAB)
  }
  if (item.kind === HQ_DEFERRED_KIND && actionId === PULSE_BELL_ACTION.open) {
    openHqScreen(HQ_DEFERRED_TAB)
  }
  if (item.kind === HQ_PROMISE_DUE_KIND && actionId === HQ_PROMISE_OPEN_ACTION) {
    openHqScreen('waiting', item.refId ? { noteId: item.refId } : undefined)
  }
  if (item.kind === HQ_REPORT_BELL_KIND && actionId === HQ_REPORT_OPEN_ACTION && item.refId) {
    openHqReport(item.refId)
  }
  // Custom build (hq-remind): a failed start keeps the line for another try.
  if (item.kind === HQ_REMIND_KIND && actionId === HQ_REMIND_ACTION && item.refId) {
    const started = await startHqRemind(item.refId)
    if (!started.ok) {
      toast.error(started.message)
      place?.say(started.message)
      return false
    }
  }
  // Custom build (hq-scout-digest): the digest leads to HQ → Today, where the requests wait.
  if (item.kind === HQ_SLACK_DIGEST_KIND && actionId === HQ_SLACK_DIGEST_OPEN_ACTION) {
    openHqScreen('today')
  }
  if (item.kind === PULSE_BELL_KIND.agentFinished && actionId === PULSE_BELL_ACTION.open) {
    const ref = readPulseBellPaneRef(item.refId)
    if (ref) {
      openPane(ref)
    }
  }
  const continueOn = readContinueOnSubscriptionAction(actionId)
  const chatSessionId = readPulseBellSessionId(item.refId)
  if (item.kind === PULSE_BELL_KIND.claudeChatLimit && continueOn && chatSessionId) {
    const moved = await window.api.claudeLimitGuard.continueOnSubscription({
      sessionId: chatSessionId,
      subscriptionId: continueOn
    })
    if (!moved.ok) {
      toast.error(
        translate('auto.pulseBell.chatLimit.moveFailed', 'The chat could not continue there'),
        { description: moved.reason }
      )
      place?.say(moved.reason)
      // Why: the stop stays recorded, so the item stays for another try.
      return false
    }
  }
  if (item.kind === PULSE_BELL_KIND.claudeAuthStop && actionId === PULSE_BELL_ACTION.continue) {
    const { resumed, waiting } = await window.api.claudeLimitGuard.continueAuthStops()
    if (resumed > 0) {
      toast.success(
        translate('auto.pulseBell.authStop.continued', 'Sent «продолжай» to {{count}} agent(s)', {
          count: resumed
        })
      )
    }
    if (waiting > 0) {
      const reason = translate(
        'auto.pulseBell.authStop.waiting',
        '{{count}} agent(s) not continued: the terminal holds unsent text, or its input cannot be read. Send or clear the text, then Continue.',
        { count: waiting }
      )
      toast.warning(reason)
      place?.say(reason)
      return false
    }
    // Why: main closes the card once nothing is stopped; an agent refused meanwhile shares its row.
    return true
  }
  if (
    item.kind === PULSE_BELL_KIND.claudeLimit &&
    actionId === PULSE_BELL_ACTION.switchAccount &&
    item.refId
  ) {
    const failure = await switchClaudeAccountTo(item.refId)
    if (failure) {
      place?.say(failure)
      return false
    }
  }
  await window.api.pulseBell.markDone(item.id, actionId)
  return true
}
