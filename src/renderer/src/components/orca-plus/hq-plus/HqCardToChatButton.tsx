// Custom build (hq-card-to-chat): «To chat» on the cards drawn outside HQ+'s own shell — the popups, the
// bell, a held call, a message to review.
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useHqPlusCardChat } from './use-hq-plus-card-chat'
import { hqPlusChatCardOfItem } from './hq-plus-chat-card'

export function HqCardToChatButton({
  item,
  onOpenChat = null,
  onPress,
  size = 'xs'
}: {
  item: PulseInboxItem
  /** The feed's own way to the asking chat, when it knows one. */
  onOpenChat?: (() => void) | null
  onPress?: () => void
  size?: 'xs' | 'sm'
}): React.JSX.Element {
  // Why a toast: a line added to the card would move Approve under the pointer.
  const { pending, open } = useHqPlusCardChat(
    () => hqPlusChatCardOfItem(item),
    (message) => toast.error(message)
  )
  return (
    <Button
      type="button"
      size={size}
      variant="ghost"
      disabled={pending}
      aria-busy={pending}
      title={translate(
        'auto.hqPlus.cardChat.hint',
        'Opens this card’s chat, or starts one about it; decides nothing'
      )}
      onClick={() => {
        onPress?.()
        const go = onOpenChat ?? open
        go()
      }}
    >
      {translate('auto.hqPlus.toChat', 'To chat')}
    </Button>
  )
}
