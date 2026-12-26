// Custom build (P7b): what Progress on the phone says of the last press, in the Mac's words.
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { hqpStyles } from './hq-plus-phone-theme'
import type { HqProgressChatSaid } from './use-mobile-hq-progress-chat'
import type { HqProgressDoneSaid } from './use-mobile-hq-progress-done'

function Note({
  text,
  failed = false,
  onHide
}: {
  text: string
  failed?: boolean
  onHide: () => void
}) {
  const t = useMobileTranslation()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={t('hqProgress.hide', 'Hide')}
      onPress={onHide}
      style={styles.note}
    >
      <Text style={failed ? hqpStyles.error : hqpStyles.hint}>{text}</Text>
    </Pressable>
  )
}

export function MobileHqProgressNotes({
  chat,
  done,
  onHideChat,
  onHideDone,
  onOpenChat
}: {
  chat: HqProgressChatSaid | null
  done: HqProgressDoneSaid | null
  onHideChat: () => void
  onHideDone: () => void
  onOpenChat: (sessionId: string, name: string) => void
}) {
  const t = useMobileTranslation()
  const next = chat && 'next' in chat && chat.kind !== 'opening' ? chat.next : null
  return (
    <View>
      {done ? (
        <Note
          failed={done.kind !== 'changed'}
          onHide={onHideDone}
          text={
            done.kind === 'failed'
              ? t(
                  'hqProgress.doneFailed',
                  'Not written, the cards stay where they were: {{reason}}',
                  { reason: done.reason }
                )
              : done.kind === 'changed'
                ? t(
                    'hqProgress.changedSince',
                    'Still on the screen, something new came in them: {{count}}',
                    { count: done.count }
                  )
                : t(
                    'hqProgress.unconfirmed',
                    'No answer came back. What was written will show once the tasks are read again.'
                  )
          }
        />
      ) : null}
      {chat?.kind === 'chatless' ? (
        <Note
          onHide={onHideChat}
          text={t('hqProgress.noChat', 'No chat is recorded for “{{task}}”', { task: chat.name })}
        />
      ) : chat?.kind === 'opening' ? (
        <Note
          onHide={onHideChat}
          text={t('hqProgress.opening', 'Opening “{{chat}}”…', { chat: chat.chat.name })}
        />
      ) : chat?.kind === 'failed' ? (
        <Note
          failed
          onHide={onHideChat}
          text={t('hqProgress.openFailed', 'Couldn’t open “{{chat}}”', { chat: chat.chat.name })}
        />
      ) : null}
      {next && chat && 'chat' in chat ? (
        <>
          <Note
            onHide={onHideChat}
            text={t('hqProgress.movedOn', '“{{from}}” passed its work on to “{{to}}”', {
              from: chat.chat.name,
              to: next.name
            })}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => onOpenChat(next.sessionId, next.name)}
            style={styles.next}
          >
            <Text style={hqpStyles.link}>
              {t('hqProgress.openNext', 'Open “{{to}}”', { to: next.name })}
            </Text>
          </Pressable>
        </>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 18, paddingVertical: 8 },
  next: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18 }
})
