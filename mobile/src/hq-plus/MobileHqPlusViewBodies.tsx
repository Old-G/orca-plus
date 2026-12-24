// Custom build (hq-plus-phone): the right panel's views as phone lists, from the desktop's shared
// rules — Agents (the chats by state), Deferred (chats left with unfinished work) and Browser.
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqAgo } from '../hq/mobile-hq-parts'
import { hqp, hqpStyles } from './hq-plus-phone-theme'
import { MobileHqPlusCard } from './MobileHqPlusCard'
import { chatRowText, MobileLeadNewerAnswer } from './MobileLeadLines'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { HqpButton, HqpButtons, HqpTile } from './mobile-hq-plus-parts'

const GROUPS = [
  { group: 'needs', label: 'Waits on you', tone: hqp.amber },
  { group: 'working', label: 'Working', tone: hqp.yellow },
  { group: 'done', label: 'Done', tone: hqp.green }
] as const

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.block}>
      <Text style={[hqpStyles.label, styles.blockLabel]}>{label}</Text>
      {children}
    </View>
  )
}

export function HqpAgentsView({
  chats,
  now,
  onOpen
}: {
  chats: readonly HqChatWireItem[]
  now: number
  onOpen: (chat: HqChatWireItem) => void
}) {
  return (
    <>
      {GROUPS.map(({ group, label, tone }) => {
        const rows = chats.filter((chat) => chat.group === group)
        return (
          <Block key={group} label={`${label} · ${rows.length}`}>
            {rows.length === 0 ? <Text style={styles.none}>None.</Text> : null}
            {rows.map((chat) => (
              <Pressable
                key={chat.key}
                accessibilityRole="button"
                onPress={() => onOpen(chat)}
                style={({ pressed }) => [styles.row, pressed && hqpStyles.pressed]}
              >
                <HqpTile name={chat.projectName} color={chat.color} />
                <View style={styles.rowBody}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {chat.title}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={2}>
                    {chat.projectName} · {chatRowText(chat)}
                  </Text>
                  <MobileLeadNewerAnswer chat={chat} style={styles.rowMeta} />
                </View>
                <Text style={[styles.mono, { color: tone }]}>{hqAgo(chat.sortAt, now)}</Text>
              </Pressable>
            ))}
          </Block>
        )
      })}
    </>
  )
}

export function HqpDeferredView({
  cards,
  ctx
}: {
  cards: readonly HqPlusCard[]
  ctx: HqpFeedContext
}) {
  return (
    <Block label={`Chats left with unfinished work · ${cards.length}`}>
      {cards.length === 0 ? (
        <Text style={styles.none}>No chat is left with unfinished work.</Text>
      ) : null}
      {cards.map((card) => (
        <MobileHqPlusCard key={card.id} card={card} flash={false} ctx={ctx} />
      ))}
    </Block>
  )
}

export function HqpBrowserView({
  url,
  onOrca,
  onSafari,
  onCopy
}: {
  url: string | null
  onOrca: () => void
  onSafari: () => void
  onCopy: () => void
}) {
  return (
    <Block label="Orca browser">
      {url ? (
        <>
          <Text style={styles.url} selectable>
            {url}
          </Text>
          <HqpButtons>
            <HqpButton label="Open in Orca browser" main onPress={onOrca} />
            <HqpButton label="Safari" onPress={onSafari} />
            <HqpButton label="Copy link" ghost onPress={onCopy} />
          </HqpButtons>
          <Text style={hqpStyles.hint}>
            Orca browser opens the page in the HQ workspace on the Mac and streams it here.
          </Text>
        </>
      ) : (
        <Text style={styles.none}>A link tapped in a card opens here.</Text>
      )}
    </Block>
  )
}

const styles = StyleSheet.create({
  block: {
    borderWidth: 1,
    borderColor: hqp.line,
    borderRadius: 14,
    backgroundColor: hqp.card,
    padding: 14,
    gap: 8
  },
  blockLabel: { color: hqp.ice },
  none: { color: hqp.faint, fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { color: hqp.fg, fontSize: 14, fontWeight: '600' },
  rowMeta: { color: hqp.faint, fontSize: 12 },
  mono: { color: hqp.faint, fontFamily: hqp.mono, fontSize: 10.5 },
  url: { color: hqp.faint, fontFamily: hqp.mono, fontSize: 12 }
})
