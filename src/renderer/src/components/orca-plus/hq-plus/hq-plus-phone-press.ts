// Custom build (hq-phone-press): a card's button pressed on the phone, run by what the same button on
// the Mac's card runs. The phone names the card by its id; what it holds is read here.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { hqPlusFeedLog } from '../../../../../shared/hq-plus-conversations'
import { isHqCodexReview } from '../../../../../shared/hq-plus-card-offer'
import {
  hqPlusDayStart,
  type HqPlusCard,
  type HqPlusLogItem
} from '../../../../../shared/hq-plus-log'
import { isHqFeed } from '../../../../../shared/hq-plus-rpc-readers'
import { HQ_PLUS_FEED_WINDOW_MS, summarizeHqPlusReport } from '../../../../../shared/hq-plus-screen'
import { hqPlusSettleKey } from '../../../../../shared/hq-plus-settled'
import type {
  HqDesktopCardAct,
  HqDesktopPress
} from '../../../../../shared/rpc-contract/hq-projects-params'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { answerHqCardOnce } from './hq-card-settling'
import {
  hqPlusReportOf,
  sendHqPlusAgentDraft,
  sendHqPlusReport,
  type HqPlusResult
} from './hq-plus-actions'
import { openHqPlusCardChat } from './hq-plus-card-chat'
import { hqPlusChatCardOf } from './hq-plus-chat-card'
import { runHqPlusCodexFix } from './hq-plus-codex-fix'
import { hqPlusCall } from './use-hq-plus-data'

const refuse = (message: string): HqPlusResult => ({ ok: false, message })
const changed = (): HqPlusResult =>
  refuse(
    translate('auto.hqPhonePress.changed', 'This card changed. Nothing was done — open it again.')
  )

/** A card or one folded into a conversation. The exact id first: a conversation and its part may
 *  share a settle key. */
export function findHqPlusCard(items: readonly HqPlusLogItem[], id: string): HqPlusCard | null {
  const cards = items
    .flatMap((item) => (item.kind === 'card' ? [item] : []))
    .flatMap((card) => [card, ...(card.conversation?.parts ?? [])])
  return (
    cards.find((card) => card.id === id) ??
    cards.find((card) => hqPlusSettleKey(card) === id) ??
    null
  )
}

async function pressCard(card: HqPlusCard, press: HqDesktopCardAct): Promise<HqPlusResult> {
  const { settings, repos, worktreesByRepo } = useAppStore.getState()
  const hqWorktreeId = findHqWorktreeId(settings?.hqPath, repos, worktreesByRepo)
  if (press.act === 'to-chat') {
    return openHqPlusCardChat(hqPlusChatCardOf(card))
  }
  if (press.act === 'send') {
    const { draftId, title, body } = press
    const own = card.type === 'approve' && !card.inbox && card.entry?.refId === draftId
    return own ? sendHqPlusAgentDraft({ ...card, title, body }, hqWorktreeId) : changed()
  }
  const path = hqPlusReportOf(card)?.path ?? null
  if (!path || isHqCodexReview(path) !== (press.act === 'fix-now')) {
    return changed()
  }
  if (press.act === 'fix-now') {
    return runHqPlusCodexFix(card, settings?.hqPath ?? null)
  }
  const page = await window.api.hqProjects.wikiPage(path)
  if (!page.ok) {
    return refuse(page.error)
  }
  // Why: a report written again since the phone read it has other proposals under these numbers.
  const { proposals } = summarizeHqPlusReport(page.markdown, path)
  if (proposals.join() !== press.proposals.join()) {
    return changed()
  }
  const text = press.proposals.map((number) => `${number} да`).join(', ')
  return sendHqPlusReport(card, text, hqWorktreeId, 'accept')
}

/** Resolves with why the press did not go through, or null. */
export async function runPhoneCardPress(
  press: Extract<HqDesktopPress, { kind: 'card' }>
): Promise<string | null> {
  const now = Date.now()
  const settledSince = hqPlusDayStart(now)
  const read = await hqPlusCall('hq.feed', { since: now - HQ_PLUS_FEED_WINDOW_MS, settledSince })
  if (!read.ok || !isHqFeed(read.result)) {
    return translate(
      'auto.hqPhonePress.unread',
      'The Mac could not read its cards. Nothing was done — try again.'
    )
  }
  const card = findHqPlusCard(hqPlusFeedLog(read.result, settledSince), press.card)
  if (!card?.open) {
    return translate('auto.hqPhonePress.gone', 'This card is already closed.')
  }
  if ([card, ...(card.conversation?.parts ?? [])].some((part) => isIncomingReview(part.inbox))) {
    return translate('auto.hqPhonePress.incoming', 'Review this incoming request on your Mac.')
  }
  // Why no lock on «To chat»: it decides nothing, and `openHqPlusCardChat` starts one chat per card.
  const result =
    press.act === 'to-chat'
      ? await pressCard(card, press)
      : await answerHqCardOnce(hqPlusSettleKey(card), () => pressCard(card, press))
  return result.ok ? null : result.message
}
