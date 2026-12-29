// Custom build (hq-chat-open): the top bar of a chat opened from HQ+ — Back, the chat, its project and
// state, and ⋯. No tab count and no swipe: the workspace's other tabs are not part of this screen.
import { useRef } from 'react'
import { Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, MoreHorizontal } from 'lucide-react-native'
import { HQP_TOUCH, hqp, hqpStyles, useHqpThemeVariables } from '../hq-plus/hq-plus-phone-theme'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { agentStateLabel } from '../worktree/agent-lineage/agent-row-display'
import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import {
  MobileSessionHeaderMoreMenu,
  type MobileSessionHeaderMoreMenuController
} from './MobileSessionHeaderMoreMenu'
import {
  useMobileSessionTabSummaries,
  usePublishTabSummaries,
  type MobileSessionTabSummariesController,
  type MobileSessionTabSummaryChannel
} from './tabs/use-mobile-session-tab-summaries'
import type { MobileSessionGroups } from './mobile-session-groups'
import type { HqChatView } from './use-hq-chat-focus'

export type MobileSessionHqHeaderController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'tabState'
  | 'sheets'
  | 'selection'
  | 'nativeChat'
  | 'markdownActions'
  | 'terminalSend'
  | 'bulkClose'
  | 'presentation'
  | 'bot'
> &
  MobileSessionTabSummariesController &
  MobileSessionHeaderMoreMenuController

export function MobileSessionHqHeader({
  controller,
  summaries,
  connectionIssue,
  view
}: {
  controller: MobileSessionHqHeaderController
  summaries: MobileSessionTabSummaryChannel
  connectionIssue: boolean
  view: HqChatView
}) {
  useHqpThemeVariables()
  const t = useMobileTranslation()
  const moreRef = useRef<HostInstance>(null)
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  const now = useNow(60_000, controller.bulkClose.visibleTabs.length > 0)
  const tabs = useMobileSessionTabSummaries(
    controller,
    controller.bot.routeBot?.bot ?? null,
    now,
    controller.nativeChat.nativeChatController.nativeChatPreWorkAgent
  )
  usePublishTabSummaries(summaries, tabs)
  const chat =
    view === 'chat'
      ? tabs.find((row) => row.tab.id === controller.tabState.activeSessionTabId)
      : undefined
  const project = controller.route.routeWorktreeName || controller.workspace.worktreeName || ''
  const status = connectionIssue
    ? controller.presentation.terminalSummary
    : chat?.dotState
      ? agentStateLabel(chat.dotState, t)
      : ''
  const openMenu = () => {
    const tabId = controller.selection.activeSessionTab?.id ?? null
    const scopeKey = mobileSessionHeaderMenuScopeKey(
      controller.route.hostId,
      controller.route.worktreeId
    )
    controller.terminalSend.openAfterKeyboardDismiss(() => {
      if (controller.tabState.activeSessionTabIdRef.current === tabId) {
        controller.sheets.setHeaderMoreActionsTarget({ scopeKey, tabId })
      }
    })
  }
  const retry = controller.connection.forceReconnectHost
  const title = chat?.title ?? project
  const subtitle = [chat ? project : '', status].filter(Boolean).join(' · ')
  return (
    <View ref={keepsKeyboard}>
      <SafeAreaView edges={['top']} style={styles.bar} testID="mobile-hq-chat-header">
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('hq.chat.back', 'Back to HQ+')}
            onPress={() => controller.markdownActions.requestLeaveSession()}
            style={({ pressed }) => [styles.button, pressed && hqpStyles.pressed]}
          >
            <ChevronLeft size={22} color={hqp.fg} />
          </Pressable>
          <Pressable
            accessibilityRole={controller.presentation.showConnectionRetry ? 'button' : 'header'}
            disabled={!controller.presentation.showConnectionRetry}
            onPress={() => void retry?.(controller.route.hostId)}
            style={styles.titles}
          >
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={styles.subtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </Pressable>
          {chat ? (
            <Pressable
              ref={moreRef}
              accessibilityRole="button"
              accessibilityLabel={t('session.header.moreActions', 'More session actions')}
              onPress={openMenu}
              style={({ pressed }) => [styles.button, pressed && hqpStyles.pressed]}
            >
              <MoreHorizontal size={20} color={hqp.mute} />
            </Pressable>
          ) : (
            <View style={styles.button} />
          )}
        </View>
      </SafeAreaView>
      <MobileSessionHeaderMoreMenu controller={controller} anchorRef={moreRef} align="end" />
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { backgroundColor: hqp.bg, borderBottomWidth: 1, borderBottomColor: hqp.line },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 4 },
  button: {
    width: HQP_TOUCH,
    height: HQP_TOUCH,
    alignItems: 'center',
    justifyContent: 'center'
  },
  titles: { flex: 1, minWidth: 0, paddingHorizontal: 4 },
  title: { color: hqp.fg, fontSize: 15, fontWeight: '600' },
  subtitle: { color: hqp.mute, fontSize: 12, marginTop: 1 }
})
