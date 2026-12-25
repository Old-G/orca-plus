// Custom build (hq-plus-phone): one decision in HQ+'s phone feed — the Mac's card, and what its buttons do
// from here. Open while it waits; once decided it folds to two lines and opens on a tap.
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileHqPlusCardView } from './MobileHqPlusCardView'
import {
  closeHqPlusPhoneWait,
  doneHqPlusPhoneConversation,
  markHqPlusPhoneDone,
  replyOnHqPlusPhoneCard,
  runHqPlusPhoneBellAction,
  sendReportDecisionsFromPhone,
  skipHqPlusPhoneOwner,
  type HqPlusPhoneResult
} from './hq-plus-phone-actions'
import { useHeldReply, useHqpCardSettling } from './hqp-card-settling'
import { useHqpCardPress } from './use-hqp-card-press'
import { useHqpReportProposals } from './use-hqp-report-proposals'
import { hqpActingCard, hqpReportPath } from './mobile-hq-plus-card-model'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { HQ_PLUS_TO_CHAT, type HqPlusOffered } from '../../../src/shared/hq-plus-card-offer'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { HqpTile } from './mobile-hq-plus-parts'

const NO_MAC: HqPlusPhoneResult = { ok: false, message: 'Not connected to the Mac.' }

export function MobileHqPlusDecisionCard({
  card,
  flash,
  ctx,
  bare
}: {
  card: HqPlusCard
  flash: boolean
  ctx: HqpFeedContext
  bare: boolean
}) {
  const [expanded, setExpanded] = useState(bare && card.open)
  // Why here too: a press refused at once changes only the hold, and its reason must show.
  useHqpCardSettling(ctx.settling)
  // Why open: a closed card leaves nothing behind, and its Undo must work at once.
  const hold = card.open ? ctx.settling?.of(card, ctx.client) : undefined
  // Why: in a conversation the owner answers one part, while the hold keeps the whole card off.
  const acting = hqpActingCard(card)
  const t = useMobileTranslation()
  const { text, type, clear } = useHeldReply(hold)
  // Why the part's: «To chat» opens the chat of what is answered here, as the Mac's does.
  const chat = ctx.chatOf(acting.sessionId ?? card.sessionId)
  const { client } = ctx
  const { busy, error, run } = useHqpCardPress(hold, () => {
    clear()
    setExpanded(false)
    ctx.onChanged()
  })
  // Why no hold: opening a chat decides nothing, so the card stays.
  const opening = useHqpCardPress(undefined, () => {})
  const act = (id: string, action: (rpc: RpcClient) => Promise<HqPlusPhoneResult>): void =>
    run(id, () => (client ? action(client) : Promise.resolve(NO_MAC)))
  const reply = (id: string, words: string): void =>
    act(id, (rpc) => replyOnHqPlusPhoneCard(rpc, acting, words, ctx.hqPath))
  const report = card.type === 'report' ? hqpReportPath(card) : null
  const proposals = useHqpReportProposals(client, card.open && report ? report.path : null)
  const answer = (id: string, words: string): void =>
    report
      ? act(id, (rpc) => sendReportDecisionsFromPhone(rpc, report.path, words))
      : reply(id, words)
  const openChat = (): void => {
    if (chat) {
      ctx.openChat(chat)
    }
  }
  const press = ({ id, act: what, value }: HqPlusOffered): void => {
    switch (what) {
      case 'to-chat':
        return chat
          ? openChat()
          : opening.run(id, () =>
              client
                ? runHqPlusPhoneBellAction(client, acting, HQ_PLUS_TO_CHAT)
                : Promise.resolve(NO_MAC)
            )
      case 'open-link':
        return ctx.openLink(value)
      case 'open-report':
        return ctx.openReport(value)
      case 'reply':
        return answer(id, value)
      case 'done':
        return act(id, (rpc) => markHqPlusPhoneDone(rpc, acting, value))
      case 'skip':
        return act(id, (rpc) => skipHqPlusPhoneOwner(rpc, acting))
      case 'wait':
        return act(id, (rpc) =>
          closeHqPlusPhoneWait(rpc, acting, value === 'resolved' ? 'resolved' : 'cancelled')
        )
      case 'conversation-done':
        return act(id, (rpc) => doneHqPlusPhoneConversation(rpc, card))
      case 'bell':
        return act(id, (rpc) => runHqPlusPhoneBellAction(rpc, acting, value))
      // Why nothing: the model leaves these to the Mac's window.
      case 'route':
      case 'codex-fix':
        return undefined
    }
  }
  return (
    <View style={styles.row}>
      {bare ? null : <HqpTile name={card.project} color={ctx.colorOf(card.project)} />}
      <View style={styles.card}>
        <MobileHqPlusCardView
          card={card}
          t={t}
          underLine={bare}
          dark={useMobileColorScheme() === 'dark'}
          flash={flash}
          chat={chat?.title ?? null}
          onOpenChat={openChat}
          onOpenLink={ctx.openLink}
          onPress={press}
          onReply={(words) => answer('reply', words)}
          text={text}
          onText={type}
          busy={busy ?? opening.busy}
          error={
            error ??
            opening.error ??
            hold?.reason ??
            (card.undelivered ? `Not delivered: ${card.undelivered}` : null)
          }
          expanded={expanded}
          onExpand={setExpanded}
          proposals={proposals}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  card: { flex: 1, minWidth: 0 }
})
