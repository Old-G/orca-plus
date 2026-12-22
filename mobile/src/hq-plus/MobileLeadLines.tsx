import { Text, type StyleProp, type TextStyle } from 'react-native'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { leadSummaryLine } from '../../../src/shared/agent-session/requests/lead-summary-pin'
import { clock } from './mobile-hq-plus-parts'

/** Custom build (lead-summary-pin): what a chat's row says. A question that waits is never covered. */
export function chatRowText(chat: HqChatWireItem): string {
  return chat.group === 'needs' || !chat.leadSummary
    ? chat.preview
    : leadSummaryLine(chat.leadSummary.text)
}

/** Custom build (lead-summary-pin): the line under a lead's summary — its newest answer and when. */
export function MobileLeadNewerAnswer({
  chat,
  style
}: {
  chat: HqChatWireItem
  style: StyleProp<TextStyle>
}) {
  const newer = chat.leadSummary?.newer
  return newer ? (
    <Text style={style} numberOfLines={1}>
      {clock(newer.at)} · {newer.text.replace(/\*\*/g, '')}
    </Text>
  ) : null
}
