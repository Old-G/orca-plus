// Custom build (hq-chat-open): what stands where the chat would be while it opens, or once it is closed.
import { StyleSheet, View } from 'react-native'
import { MessageSquareOff } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { hqp } from '../hq-plus/hq-plus-phone-theme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileSessionContentState } from './MobileSessionContentState'
import type { MobileSessionGroups } from './mobile-session-groups'
import type { HqChatView } from './use-hq-chat-focus'

export type MobileSessionHqWaitingController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'hostDetails' | 'markdownActions' | 'tabReconciliation' | 'hqChat'
>

export function MobileSessionHqWaiting({
  controller,
  view
}: {
  controller: MobileSessionHqWaitingController
  view: Exclude<HqChatView, 'chat'>
}) {
  const t = useMobileTranslation()
  if (view === 'gone') {
    return (
      <View style={styles.screen}>
        <MobileStateView
          icon={MessageSquareOff}
          title={t('hq.chat.closed', 'This chat is closed')}
          message={t('hq.chat.closedMessage', 'It is no longer open on the computer.')}
          action={{
            label: t('hq.chat.back', 'Back to HQ+'),
            onPress: () => controller.markdownActions.requestLeaveSession()
          }}
        />
      </View>
    )
  }
  const reconnect = controller.connection.forceReconnectHost
  return (
    <View style={styles.screen}>
      <MobileSessionContentState
        connState={controller.connection.connState}
        hostName={controller.hostDetails.hostName}
        lastTabs={null}
        loading
        creating={false}
        createError=""
        onReconnect={reconnect ? () => void reconnect(controller.route.hostId) : null}
        onRetryTabs={() => {
          controller.hqChat?.retry()
          void controller.tabReconciliation.fetchSessionTabs()
        }}
        onNewTab={() => {}}
      />
    </View>
  )
}

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: hqp.bg } })
