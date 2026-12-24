// Custom build (phone-hq): what an open work's page holds — its open cards and chats, the Mac's checkpoint, its review.
import { StyleSheet, View } from 'react-native'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { HeadquartersCheckpoint } from '../../../src/shared/hq-plus-views/HeadquartersCheckpoint'
import { HeadquartersPhoneOwn } from '../../../src/shared/hq-plus-views/HeadquartersPhone'
import { HeadquartersPhoneFacts } from '../../../src/shared/hq-plus-views/HeadquartersPhoneWork'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { headquartersWorkWords } from './mobile-headquarters-copy'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { MobileWorkReview } from './MobileBoardReview'
import { BoardChats } from './MobileBoardChats'
import { HeadquartersCards } from './MobileHeadquartersCards'

export function MobileHeadquartersWork({
  card,
  rows,
  focus,
  inboxContext,
  chats,
  hostId,
  client,
  onNavigate,
  onOpen,
  onRefresh
}: {
  card: HeadquartersCard
  /** The open cards that belong to this work. */
  rows: HqPlusCard[]
  focus?: string
  inboxContext?: HqpFeedContext
  chats: HqChatWireItem[]
  hostId?: string | null
  client: RpcClient | null
  onNavigate?: (href: string) => void
  onOpen: (item: HqChatWireItem) => void
  onRefresh: () => void
}) {
  const t = useMobileTranslation()
  const words = headquartersWorkWords(t, intlLocaleFor(useMobileUiLocale()))
  const asked = new Set(rows.map((row) => row.id))
  const said = { ...card, decisions: card.decisions.filter((d) => !asked.has(d.id)) }
  return (
    <>
      <HeadquartersPhoneOwn>
        <View style={styles.own}>
          {inboxContext ? <HeadquartersCards rows={rows} focus={focus} ctx={inboxContext} /> : null}
          {card.lead || card.members.length ? (
            <BoardChats
              key={JSON.stringify([card.workId, card.lead, card.worktreeId])}
              card={card}
              chats={chats}
              hostId={hostId}
              client={client}
              onNavigate={onNavigate}
              onOpen={onOpen}
              board={false}
            />
          ) : null}
        </View>
      </HeadquartersPhoneOwn>
      <HeadquartersCheckpoint card={said} words={words}>
        <HeadquartersPhoneFacts card={card} words={words} />
        <HeadquartersPhoneOwn>
          <MobileWorkReview
            key={card.result?.token}
            client={client}
            card={card}
            onChanged={onRefresh}
          />
        </HeadquartersPhoneOwn>
      </HeadquartersCheckpoint>
    </>
  )
}

const styles = StyleSheet.create({ own: { gap: 8, paddingHorizontal: 16, paddingTop: 12 } })
