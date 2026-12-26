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
import { pressHqPlusPhoneCard } from './hq-plus-phone-press'
import { HQP_UNCONFIRMED, useHqpCardSettling } from './hqp-card-settling'
import { useHeldReply } from './use-held-reply'
import { hqpCardSaid, useHqpCardChat } from './use-hqp-card-chat'
import { useHqpCardPress } from './use-hqp-card-press'
import { useHqpReportProposals } from './use-hqp-report-proposals'
import { hqpHasProjectSend, useHqpProjectSend } from './use-hqp-project-send'
import { MobileHqPlusProjectSend } from './MobileHqPlusProjectSend'
import { MobileHqPlusCardParts } from './MobileHqPlusCardParts'
import { useHqpCardParts } from './use-hqp-card-parts'
import { hqpActingCard, hqpReportPath } from './mobile-hq-plus-card-model'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HqPlusOffered } from '../../../src/shared/hq-plus-card-offer'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { HqpTile } from './mobile-hq-plus-parts'

const NO_MAC: HqPlusPhoneResult = { ok: false, message: 'Not connected to the Mac.' }

export function MobileHqPlusDecisionCard({
  card,
  flash,
  ctx,
  bare,
  asksAlone = false
}: {
  card: HqPlusCard
  flash: boolean
  ctx: HqpFeedContext
  bare: boolean
  asksAlone?: boolean
}) {
  // Why here too: a press refused at once changes only the hold, and its reason must show.
  useHqpCardSettling(ctx.settling)
  // Why open: a closed card leaves nothing behind, and its Undo must work at once.
  const hold = card.open ? ctx.settling?.of(card, ctx.client) : undefined
  // Why: in a conversation the owner answers one part, while the hold keeps the whole card off.
  const acting = hqpActingCard(card)
  const [expanded, setExpanded] = useState(
    card.open && (bare || hqpHasProjectSend(ctx.settling, acting))
  )
  const shown = card.open && (expanded || card.type === 'conversation')
  const project = useHqpProjectSend(ctx, card, acting, shown)
  const parts = useHqpCardParts(ctx, card, acting, shown)
  // Why not both: a card out to several projects has no single send to wait for.
  const single = parts.parts ? null : project
  const t = useMobileTranslation()
  const typed = useHeldReply(ctx.settling, card, asksAlone)
  // Why the part's: «To chat» opens the chat of what is answered here, as the Mac's does.
  const toChat = useHqpCardChat(ctx, acting.id, acting.sessionId ?? card.sessionId)
  const { client } = ctx
  const { busy, error, run } = useHqpCardPress(hold, () => {
    setExpanded(false)
    ctx.onChanged()
  })
  const act = (id: string, action: (rpc: RpcClient) => Promise<HqPlusPhoneResult>): void => {
    if (!single?.locked() && !parts.locked()) {
      run(id, async () => {
        const message = client && (await parts.stop())
        return message ? { ok: false, message } : client ? action(client) : NO_MAC
      })
    }
  }
  const reply = (id: string, words: string): void =>
    act(id, (rpc) => replyOnHqPlusPhoneCard(rpc, acting, words, ctx.hqPath))
  const report = card.type === 'report' ? hqpReportPath(card) : null
  const proposals = useHqpReportProposals(client, card.open && report ? report.path : null)
  const answer = (id: string, words: string): void =>
    report
      ? act(id, (rpc) => sendReportDecisionsFromPhone(rpc, report.path, words))
      : reply(id, words)
  const openChat = (): void => toChat.open?.()
  const press = ({ id, act: what, value }: HqPlusOffered): void => {
    switch (what) {
      case 'to-chat':
        return openChat()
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
      case 'codex-fix':
        return act(id, (rpc) => pressHqPlusPhoneCard(rpc, { press: 'fix-now', card: acting.id }))
      // Why nothing: the model leaves it to the Mac's window.
      case 'route':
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
          chat={toChat.chat?.title ?? null}
          onOpenChat={openChat}
          onOpenLink={ctx.openLink}
          onPress={press}
          onReply={() => typed.send((words) => answer('reply', words))}
          moved={typed.moved}
          onAdopt={typed.adopt}
          text={typed.text}
          onText={typed.type}
          locked={typed.sending}
          busy={busy ?? (single?.busy || parts.holds ? 'project' : typed.sending ? 'reply' : null)}
          chatBusy={toChat.busy}
          said={toChat.note}
          error={
            hqpCardSaid(
              error ??
                hold?.reason ??
                (typed.unsure ? HQP_UNCONFIRMED : null) ??
                (card.undelivered ? `Not delivered: ${card.undelivered}` : null),
              null,
              { error: toChat.error, note: null }
            ).error
          }
          expanded={expanded}
          onExpand={setExpanded}
          proposals={proposals}
          projects={
            card.open && (parts.parts || parts.said || project.part) ? (
              <>
                <MobileHqPlusCardParts state={parts} t={t} busy={busy !== null} />
                {single?.part ? (
                  <MobileHqPlusProjectSend
                    // Why: marks belong to the message they were made on.
                    key={parts.message}
                    part={{
                      ...single.part,
                      // Why asked now: several may have gone in this very frame.
                      press: (slug) => void (parts.locked() || single.part?.press(slug))
                    }}
                    client={client}
                    t={t}
                    busy={busy !== null || parts.holds}
                    several={
                      parts.able
                        ? {
                            sending: parts.busy,
                            send: (slugs) => void (single.locked() || parts.sendTo(slugs))
                          }
                        : null
                    }
                    chatTitle={(sessionId) => ctx.chatOf(sessionId)?.title ?? null}
                    onOpenChat={(sessionId) => {
                      const chat = ctx.chatOf(sessionId)
                      if (chat) {
                        ctx.openChat(chat)
                      }
                    }}
                  />
                ) : null}
              </>
            ) : null
          }
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  card: { flex: 1, minWidth: 0 }
})
