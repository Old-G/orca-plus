// Custom build (board-lead-full-text, owner 22.12): two lines under a lead on the phone's Board, and the
// whole summary and newest answer in place on a press, read from the chat then.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { AgentSessionHistoryResult } from '../../../src/shared/agent-session/agent-session-wire'
import {
  hqBoardPartsAtHand,
  readHqBoardFullText,
  type HqBoardFullPart,
  type HqBoardOpenRows
} from '../../../src/shared/hq-board-full-text'
import type { HqBoardRow } from '../../../src/shared/hq-board-wire'
import { hqPlusStamp } from '../../../src/shared/hq-plus-stamp'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import type { useMobileTranslation } from '../i18n/use-mobile-translation'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { readMobileNativeChatItem } from '../session/native-chat/transcript/projection/mobile-native-chat-item-read'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqp, HQP_TOUCH, hqpStyles } from './hq-plus-phone-theme'

type Translate = ReturnType<typeof useMobileTranslation>

const labelOf = (kind: HqBoardFullPart['kind'], t: Translate): string =>
  kind === 'summary'
    ? t('board.summary', 'Summary')
    : kind === 'new'
      ? t('board.newAnswer', 'New')
      : t('board.lastAnswer', 'Last answer')

function readFullText(client: RpcClient | null, sessionId: string | null, row: HqBoardRow) {
  if (!client || !sessionId) {
    return Promise.reject(new Error('the chat is out of reach'))
  }
  if (row.newer && !row.summaryItemId) {
    return Promise.reject(new Error('an older Mac does not name the summary'))
  }
  return readHqBoardFullText(
    {
      item: (itemId) => readMobileNativeChatItem({ client, sessionId }, itemId),
      page: async (cursor, limit) =>
        (
          await callAgentSession<AgentSessionHistoryResult>(client, 'agentSession.history', {
            sessionId,
            limit,
            ...(cursor ? { direction: 'before', cursor } : { direction: 'tail' })
          })
        ).page
    },
    row.summaryItemId ?? null
  )
}

/** One folded text. A phone does not say whether it cut a text, so an unseen whole copy is measured. */
function FoldedText({
  text,
  lines,
  toggleRoom,
  onCut,
  onMiddle
}: {
  text: string
  lines: number
  /** The width kept free at the text's end. */
  toggleRoom: number
  onCut: (cut: boolean) => void
  /** Where the text's last line runs, for the button at its end. */
  onMiddle?: (y: number) => void
}) {
  const [whole, setWhole] = useState(0)
  const [folded, setFolded] = useState(0)
  const cut = folded > 0 && whole > folded + 1
  useEffect(() => onCut(cut), [cut, onCut])
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) =>
        onMiddle?.(layout.y + layout.height - SAYS_LINE / 2)
      }
    >
      <Text
        style={[styles.says, { marginRight: toggleRoom }]}
        numberOfLines={lines}
        onLayout={({ nativeEvent }) => setFolded(nativeEvent.layout.height)}
      >
        {text}
      </Text>
      <Text
        style={[styles.says, styles.unseen]}
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onLayout={({ nativeEvent }) => setWhole(nativeEvent.layout.height)}
      >
        {text}
      </Text>
    </View>
  )
}

export function useMobileBoardLeadText({
  row,
  project,
  rows,
  client,
  sessionId,
  now,
  t
}: {
  row: HqBoardRow
  /** Named before the summary when the row stands outside its project. */
  project: string | null
  rows: HqBoardOpenRows
  client: RpcClient | null
  sessionId: string | null
  now: number
  t: Translate
}): { lines: ReactNode; toggle: ReactNode; full: ReactNode } {
  const { summary, newer } = row
  // «Your move» stands under the lines: the summary keeps one, the newest answer waits for the press.
  const newerLine = row.ask ? null : newer
  const open = useSyncExternalStore(
    rows.subscribe,
    () => rows.get(row.key),
    () => rows.get(row.key)
  )
  // The folded lines stay until the text is read, so the row changes height once.
  const isOpen = !!open && row.lead
  const shown = isOpen && (open.parts !== null || open.failed)
  const [summaryCut, setSummaryCut] = useState(false)
  const [newerCut, setNewerCut] = useState(false)
  const [middle, setMiddle] = useState<number | null>(null)
  const [toggleWidth, setToggleWidth] = useState(84)
  const version = JSON.stringify([!!client, sessionId, row.summaryItemId, summary, newer])
  const want = { version, read: () => readFullText(client, sessionId, row) }
  useEffect(() => {
    if (isOpen) {
      rows.follow(row.key, want)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `want` is new each render; `version` names it.
  }, [isOpen, rows, row.key, version])

  const hasToggle =
    row.lead && (isOpen || (!!summary && (summaryCut || (newerLine ? newerCut : !!newer))))
  const label = shown ? t('board.showLess', 'Show less') : t('board.showAll', 'Show all')
  return {
    lines:
      shown || !summary ? null : (
        <>
          <FoldedText
            // Its line can become the last one without moving, and only a new mount reports the place again.
            key={newerLine ? 'above' : 'last'}
            text={[project, summary].filter(Boolean).join(' · ')}
            lines={newer || row.ask ? 1 : 2}
            toggleRoom={hasToggle && !newerLine ? toggleWidth : 0}
            onCut={setSummaryCut}
            onMiddle={newerLine ? undefined : setMiddle}
          />
          {newerLine ? (
            <FoldedText
              text={newerLine.text}
              lines={1}
              toggleRoom={hasToggle ? toggleWidth : 0}
              onCut={setNewerCut}
              onMiddle={setMiddle}
            />
          ) : null}
        </>
      ),
    toggle: hasToggle ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label} · ${row.name}`}
        accessibilityState={{ expanded: shown, busy: isOpen && !shown }}
        onLayout={({ nativeEvent }) => setToggleWidth(nativeEvent.layout.width)}
        style={({ pressed }) => [
          styles.toggle,
          shown ? styles.toggleOpen : { top: (middle ?? 0) - HQP_TOUCH / 2 },
          pressed && hqpStyles.pressed
        ]}
        onPress={() => (isOpen ? rows.close(row.key) : rows.open(row.key, want))}
      >
        <Text style={styles.toggleLabel}>{label}</Text>
      </Pressable>
    ) : null,
    full: shown ? (
      <View style={styles.full}>
        {(open.parts ?? hqBoardPartsAtHand(row)).map((part, index) => (
          <View key={part.kind}>
            <Text
              style={[
                styles.label,
                index === 0 && [styles.firstLabel, { marginRight: toggleWidth }]
              ]}
            >
              {[labelOf(part.kind, t), part.at === null ? null : hqPlusStamp(part.at, now)]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <MobileMarkdown content={part.text} />
          </View>
        ))}
        {open.failed ? (
          <Text style={styles.label} accessibilityLiveRegion="polite">
            {t(
              'board.fullUnread',
              'The chat could not be read just now, so this may not be all of it.'
            )}
          </Text>
        ) : null}
      </View>
    ) : null
  }
}

const SAYS_LINE = 18
const styles = StyleSheet.create({
  says: { color: hqp.mute, fontSize: 13, lineHeight: SAYS_LINE },
  unseen: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0, pointerEvents: 'none' },
  toggle: {
    position: 'absolute',
    right: 0,
    minHeight: HQP_TOUCH,
    minWidth: HQP_TOUCH,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'flex-end'
  },
  // In the row's column, after the header: level with the first label of the text.
  toggleOpen: {
    position: 'relative',
    alignSelf: 'flex-end',
    marginTop: -12,
    marginBottom: -HQP_TOUCH,
    zIndex: 1
  },
  toggleLabel: { color: hqp.mute, fontSize: 13, fontWeight: '500' },
  full: { gap: 12, paddingHorizontal: 12, paddingBottom: 12 },
  label: { color: hqp.mute, fontSize: 12.5, lineHeight: 18, marginBottom: 6 },
  firstLabel: { marginTop: (HQP_TOUCH - 18) / 2 }
})
