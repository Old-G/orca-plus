// Custom build (headquarters)
import { useMemo, useState } from 'react'
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import {
  HQ_SECTIONS,
  readHeadquarters,
  worksFor,
  withOpenChats,
  nextStep,
  workStatus,
  sourceLabel,
  type HeadquartersSection
} from '../../../src/shared/hq-headquarters'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import { hqPlusPhoneChatOf, hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { hqp, hqpStyles, HQP_TOUCH } from './hq-plus-phone-theme'

export function MobileHeadquarters({
  feed,
  room,
  chats,
  search,
  initialWorkId,
  onLeaveLink,
  onOpen,
  onRefresh,
  onFeed
}: {
  feed: HqFeedResult | null
  room: string | null
  chats: HqChatWireItem[]
  search: string | null
  initialWorkId: string | null
  onLeaveLink?: () => void
  onOpen: (item: HqChatWireItem) => void
  onRefresh: () => void
  onFeed: () => void
}) {
  const [section, setSection] = useState<HeadquartersSection>('Feed')
  const [workId, setWorkId] = useState(initialWorkId)
  const snapshot = useMemo(() => readHeadquarters(feed?.headquarters), [feed])
  const cards = useMemo(
    () =>
      snapshot && snapshot.room === room
        ? withOpenChats(
            snapshot,
            chats.flatMap((chat) => {
              const session = hqPlusPhoneChatSession(chat)
              return session
                ? [
                    {
                      session,
                      connectors: chat.connectors,
                      title: chat.title || chat.projectName,
                      project: chat.projectName,
                      at: chat.sortAt,
                      lead: !!chat.lead,
                      group: chat.group,
                      needsOwner: chat.group === 'needs'
                    }
                  ]
                : []
            })
          )
        : [],
    [snapshot, chats, room]
  )
  const shown = useMemo(() => worksFor(cards, section, search ?? ''), [cards, section, search])
  const selected = cards.find((card) => card.workId === workId)
  if (!feed || (snapshot && snapshot.room !== room)) {
    return <Text style={styles.message}>Loading work…</Text>
  }
  if (!snapshot) {
    return (
      <View style={styles.detail}>
        <Text style={styles.body}>
          Update the Mac for Headquarters. You can still use the original Feed.
        </Text>
        <Pressable accessibilityRole="button" style={styles.action} onPress={onFeed}>
          <Text style={hqpStyles.link}>Open Feed</Text>
        </Pressable>
      </View>
    )
  }
  if (workId) {
    const chat = hqPlusPhoneChatOf(chats, selected?.lead ?? null)
    return (
      <ScrollView contentContainerStyle={styles.detail}>
        <Pressable
          accessibilityRole="button"
          style={styles.action}
          onPress={() => {
            setWorkId(null)
            if (initialWorkId) {
              onLeaveLink?.()
            }
          }}
        >
          <Text style={hqpStyles.link}>‹ Back to {section}</Text>
        </Pressable>
        {selected ? (
          <View style={styles.card}>
            <Text style={hqpStyles.label}>
              {workStatus(selected)} ·{' '}
              {sourceLabel(selected) || selected.project || selected.origin}
            </Text>
            <Text style={styles.title}>{selected.title}</Text>
            <Text style={hqpStyles.hint}>
              {selected.plan || selected.origin} · {new Date(selected.at).toLocaleString()}
            </Text>
            {chat ? (
              <Pressable
                accessibilityRole="button"
                style={styles.action}
                onPress={() => onOpen(chat)}
              >
                <Text style={hqpStyles.link}>Open chat · {chat.title}</Text>
              </Pressable>
            ) : (
              <Text style={hqpStyles.hint}>Review or restore this work on the Mac.</Text>
            )}

            {selected.members.map((id) => {
              if (id === selected.lead) {
                return null
              }
              const member = hqPlusPhoneChatOf(chats, id)
              return member ? (
                <Pressable
                  key={member.key}
                  accessibilityRole="button"
                  style={styles.action}
                  onPress={() => onOpen(member)}
                >
                  <Text style={hqpStyles.link}>
                    Open agent · {member.title || member.projectName}
                  </Text>
                </Pressable>
              ) : null
            })}
            {selected.goal ? <Text style={styles.body}>{selected.goal}</Text> : null}
            {selected.total > 0 ? (
              <Text style={hqpStyles.hint}>
                {selected.finished}/{selected.total} steps closed
                {selected.previous &&
                  ` · Previously ${selected.previous.finished}/${selected.previous.total}`}
              </Text>
            ) : null}
            {selected.next ? <Text style={styles.body}>{selected.next}</Text> : null}
            {selected.decision ? <Text style={styles.body}>{selected.decision}</Text> : null}
            {selected.result && (
              <Text style={styles.body}>
                Local review · {selected.result.stale ? 'Changed' : selected.result.phase} ·{' '}
                {selected.result.evidence || selected.result.scope || selected.result.reason}
              </Text>
            )}
            {selected.sources?.map((s) => (
              <Text key={JSON.stringify([s.place, s.thread])} style={hqpStyles.hint}>
                {s.provider} · {s.count} updates ·{' '}
                {s.last ? new Date(s.last).toLocaleString() : 'No events yet'}
              </Text>
            ))}
            {selected.decisions.map((d) => (
              <Text key={d.id} style={styles.body}>
                {d.source} · {d.title}
              </Text>
            ))}
            {selected.questions.map((q) => (
              <View key={q.id} style={styles.thread}>
                <Text style={hqpStyles.hint}>
                  {q.source} · {q.pending ? 'Unread answer' : q.open ? 'Waiting' : 'Closed'}
                </Text>
                <Text style={styles.title}>{q.title}</Text>
                {q.answers.map((a) => (
                  <Text style={styles.body} key={a.id}>
                    {a.correction ? 'Correction · ' : ''}
                    {a.text}
                  </Text>
                ))}
              </View>
            ))}
            <Text style={hqpStyles.hint}>Approve outgoing messages on the Mac.</Text>
          </View>
        ) : (
          <Text style={styles.body}>Work unavailable in this room.</Text>
        )}
      </ScrollView>
    )
  }
  return (
    <View style={styles.feed}>
      <View>
        <ScrollView horizontal contentContainerStyle={styles.bar}>
          {HQ_SECTIONS.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: section === name }}
              style={[styles.action, section === name && styles.active]}
              onPress={() => setSection(name)}
            >
              <Text style={hqpStyles.buttonLabel}>{name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <FlatList
        data={shown}
        keyExtractor={(card) => card.workId}
        refreshing={false}
        onRefresh={onRefresh}
        contentContainerStyle={styles.detail}
        ListEmptyComponent={<Text style={hqpStyles.hint}>No matching work.</Text>}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            style={styles.card}
            onPress={() => setWorkId(item.workId)}
          >
            <Text style={hqpStyles.hint}>
              {workStatus(item)} · {sourceLabel(item) || item.project || item.origin}
            </Text>
            <Text numberOfLines={2} style={styles.title}>
              {section === 'Goals' ? item.goal : item.title}
            </Text>
            <Text numberOfLines={3} style={styles.body}>
              {section === 'Agents' ? item.address || item.lead : nextStep(item)}
            </Text>
            {item.total > 0 ? (
              <Text style={hqpStyles.hint}>
                {item.finished}/{item.total} steps closed
              </Text>
            ) : null}
          </Pressable>
        )}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  feed: { flex: 1 },
  detail: { padding: 14, gap: 12 },
  message: { padding: 16, color: hqp.mute },
  card: {
    borderWidth: 1,
    borderColor: hqp.line,
    borderRadius: 12,
    backgroundColor: hqp.card,
    padding: 16,
    gap: 8
  },
  thread: { borderTopWidth: 1, borderColor: hqp.line, paddingTop: 12, gap: 8 },
  title: { color: hqp.fg, fontWeight: '600', fontSize: 16 },
  body: { color: hqp.mute, fontSize: 14, lineHeight: 20 },
  bar: { paddingHorizontal: 8, gap: 4 },
  action: {
    paddingHorizontal: 10,
    minHeight: HQP_TOUCH,
    justifyContent: 'center',
    borderRadius: 12
  },
  active: { backgroundColor: hqp.soft2 }
})
