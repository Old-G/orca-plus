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
  skipHqPlusPhoneOwner,
  type HqPlusPhoneResult
} from './hq-plus-phone-actions'
import { useHeldReply } from './hqp-card-settling'
import { useHqpCardPress } from './use-hqp-card-press'
import type { HqpOffered } from './mobile-hq-plus-card-model'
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
  const [expanded, setExpanded] = useState(false)
  // Why open: a closed card leaves nothing behind, and its Undo must work at once.
  const hold = card.open ? ctx.settling?.of(card, ctx.client) : undefined
  const { text, type, clear } = useHeldReply(hold)
  const chat = ctx.chatOf(card.sessionId)
  const { client } = ctx
  const { busy, error, run } = useHqpCardPress(hold, () => {
    clear()
    setExpanded(false)
    ctx.onChanged()
  })
  const act = (id: string, action: (rpc: RpcClient) => Promise<HqPlusPhoneResult>): void =>
    run(id, () => (client ? action(client) : Promise.resolve(NO_MAC)))
  const reply = (id: string, words: string): void =>
    act(id, (rpc) => replyOnHqPlusPhoneCard(rpc, card, words, ctx.hqPath))
  const openChat = (): void => {
    if (chat) {
      ctx.openChat(chat)
    }
  }
  const press = ({ id, act: what, value }: HqpOffered): void => {
    switch (what) {
      case 'to-chat':
        return openChat()
      case 'open-link':
        return ctx.openLink(value)
      case 'open-report':
        return ctx.openReport(value)
      case 'reply':
        return reply(id, value)
      case 'done':
        return act(id, (rpc) => markHqPlusPhoneDone(rpc, card, value))
      case 'skip':
        return act(id, (rpc) => skipHqPlusPhoneOwner(rpc, card))
      case 'wait':
        return act(id, (rpc) =>
          closeHqPlusPhoneWait(rpc, card, value === 'resolved' ? 'resolved' : 'cancelled')
        )
      case 'conversation-done':
        return act(id, (rpc) => doneHqPlusPhoneConversation(rpc, card))
      case 'bell':
        return act(id, (rpc) => runHqPlusPhoneBellAction(rpc, card, value))
    }
  }
  return (
    <View style={styles.row}>
      {bare ? null : <HqpTile name={card.project} color={ctx.colorOf(card.project)} />}
      <View style={styles.card}>
        <MobileHqPlusCardView
          card={card}
          dark={useMobileColorScheme() === 'dark'}
          flash={flash}
          chat={chat?.title ?? null}
          onOpenChat={openChat}
          onOpenLink={ctx.openLink}
          onPress={press}
          onReply={(words) => reply('reply', words)}
          text={text}
          onText={type}
          busy={busy}
          error={
            error ??
            hold?.reason ??
            (card.undelivered ? `Not delivered: ${card.undelivered}` : null)
          }
          expanded={expanded}
          onExpand={setExpanded}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  card: { flex: 1, minWidth: 0 }
})
