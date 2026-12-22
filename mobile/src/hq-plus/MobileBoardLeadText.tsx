// Custom build (board-lead-full-text, owner 22.12): two lines under a lead on the phone's Board, and the
// whole summary and newest answer in place on a press, read from the chat then.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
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
import {
  MobileBoardFoldBox,
  useMobileBoardFoldSwap,
  type MobileBoardFoldSwap
} from './mobile-board-fold-swap'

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
  onCut
}: {
  text: string
  lines: number
  /** The width kept free at the text's end. */
  toggleRoom: number
  onCut: (cut: boolean) => void
}) {
  const [whole, setWhole] = useState(0)
  const [folded, setFolded] = useState(0)
  const isMeasured = folded > 0 && whole > 0
  const cut = whole > folded + 1
  // Unmeasured says nothing: a false «not cut» would unmount the button that holds the focus.
  useEffect(() => {
    if (isMeasured) {
      onCut(cut)
    }
  }, [isMeasured, cut, onCut])
  return (
    <View>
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

/** Folded, it ends the lines' last one; opened, it is level with the text's first label. It rides between. */
function ToggleRide({
  swap: { progress },
  below,
  children
}: {
  swap: MobileBoardFoldSwap
  /** From the lines' end to the row's. */
  below: number
  children: ReactNode
}) {
  const style = useAnimatedStyle(() => {
    const folded = -(below + SAYS_LINE / 2)
    return {
      transform: [{ translateY: folded + (LABEL_LINE / 2 - folded) * progress.value }]
    }
  }, [below, progress])
  return <Animated.View style={[styles.ride, style]}>{children}</Animated.View>
}

export function useMobileBoardLeadText({
  row,
  project,
  rows,
  below,
  client,
  sessionId,
  now,
  t
}: {
  row: HqBoardRow
  /** Named before the summary when the row stands outside its project. */
  project: string | null
  rows: HqBoardOpenRows
  /** From the end of the lines to the end of the row's own button. */
  below: number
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
  const swap = useMobileBoardFoldSwap(shown)
  // A closed row forgets its text, which must stay drawn while the row folds.
  const [lastOpen, setLastOpen] = useState(open)
  if (shown && lastOpen !== open) {
    setLastOpen(open)
  }
  const drawn = shown ? open : lastOpen
  const [summaryCut, setSummaryCut] = useState(false)
  const [newerCut, setNewerCut] = useState(false)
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
    row.lead &&
    (isOpen || swap.moving || (!!summary && (summaryCut || (newerLine ? newerCut : !!newer))))
  const label = shown ? t('board.showLess', 'Show less') : t('board.showAll', 'Show all')
  return {
    lines:
      row.lead && (swap.moving || (!shown && !!summary)) ? (
        <MobileBoardFoldBox swap={swap} side={false}>
          {summary ? (
            <FoldedText
              text={[project, summary].filter(Boolean).join(' · ')}
              lines={newer || row.ask ? 1 : 2}
              toggleRoom={hasToggle && !newerLine ? toggleWidth : 0}
              onCut={setSummaryCut}
            />
          ) : null}
          {summary && newerLine ? (
            <FoldedText
              text={newerLine.text}
              lines={1}
              toggleRoom={hasToggle ? toggleWidth : 0}
              onCut={setNewerCut}
            />
          ) : null}
        </MobileBoardFoldBox>
      ) : null,
    toggle: hasToggle ? (
      <ToggleRide swap={swap} below={below}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label} · ${row.name}`}
          accessibilityState={{ expanded: shown, busy: isOpen && !shown }}
          onLayout={({ nativeEvent }) => setToggleWidth(nativeEvent.layout.width)}
          style={({ pressed }) => [styles.toggle, pressed && hqpStyles.pressed]}
          onPress={() =>
            isOpen
              ? rows.close(row.key)
              : rows.open(row.key, want, swap.moving ? lastOpen : undefined)
          }
        >
          <Text style={styles.toggleLabel}>{label}</Text>
        </Pressable>
      </ToggleRide>
    ) : null,
    full:
      drawn && (shown || swap.moving) ? (
        <MobileBoardFoldBox swap={swap} side>
          <View style={styles.full}>
            {(drawn.parts ?? hqBoardPartsAtHand(row)).map((part, index) => (
              <View key={part.kind}>
                <Text style={[styles.label, index === 0 && { marginRight: toggleWidth }]}>
                  {[labelOf(part.kind, t), part.at === null ? null : hqPlusStamp(part.at, now)]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <MobileMarkdown content={part.text} />
              </View>
            ))}
            {drawn.failed ? (
              <Text style={styles.label} accessibilityLiveRegion="polite">
                {t(
                  'board.fullUnread',
                  'The chat could not be read just now, so this may not be all of it.'
                )}
              </Text>
            ) : null}
          </View>
        </MobileBoardFoldBox>
      ) : null
  }
}

const SAYS_LINE = 16
const LABEL_LINE = 18
const styles = StyleSheet.create({
  says: { color: hqp.mute, fontSize: 12, lineHeight: SAYS_LINE },
  unseen: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0, pointerEvents: 'none' },
  // Centred on the end of the row's button, and it takes no height of its own.
  ride: {
    alignSelf: 'flex-end',
    marginTop: -HQP_TOUCH / 2,
    marginBottom: -HQP_TOUCH / 2,
    zIndex: 1
  },
  toggle: {
    minHeight: HQP_TOUCH,
    minWidth: HQP_TOUCH,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'flex-end'
  },
  toggleLabel: { color: hqp.mute, fontSize: 12, fontWeight: '500' },
  full: { gap: 12, paddingHorizontal: 12, paddingBottom: 12 },
  label: { color: hqp.mute, fontSize: 12.5, lineHeight: LABEL_LINE, marginBottom: 6 }
})
