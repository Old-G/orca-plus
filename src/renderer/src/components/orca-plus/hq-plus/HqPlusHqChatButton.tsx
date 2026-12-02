// Custom build (hq-feed-mechanical T1): «HQ» beside «+ Chat» — a new, empty Claude chat in the HQ
// workspace, shown on the right with the cursor in its input and nothing sent. No `hqPath`, no button.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { startHqEmptyChat } from '../hq/hq-ask-chat'

export function HqPlusHqChatButton({
  hqPath,
  hqWorktreeId
}: {
  hqPath: string | null
  hqWorktreeId: string | null
}): React.JSX.Element | null {
  if (!hqPath) {
    return null
  }
  return (
    <button
      type="button"
      className="hqp-pill hqp-newchat-btn"
      title={translate('auto.hqPlus.hqChat.title', 'New chat in HQ')}
      onClick={() => {
        const result = hqWorktreeId
          ? startHqEmptyChat(hqWorktreeId)
          : ({
              ok: false,
              message: translate(
                'auto.hq.today.noHqWorkspace',
                'The HQ workspace is not open in Orca.'
              )
            } as const)
        if (!result.ok) {
          toast.error(result.message)
        }
      }}
    >
      {translate('auto.hqPlus.hqChat.label', 'HQ')}
    </button>
  )
}
