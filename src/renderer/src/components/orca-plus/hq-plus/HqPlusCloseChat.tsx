// Custom build (hq-plus-ui-v3): × on a chat in HQ+ — closes its tab (it stays in History to reopen);
// a chat that is still working asks once, in a line, before it goes.
import { Pin } from 'lucide-react'
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { dropDoubleClick } from './hq-card-settling'

export type HqPlusChatCloser = {
  working: boolean
  close: () => void
  dismiss?: boolean
  /** Custom build (hq-plus-close-terminal): a terminal agent — its × closes the terminal tab. */
  terminal?: boolean
  /** Other agents in the same terminal tab that close with it; asks first when there are any. */
  mates?: number
  /** Custom build (hq-chat-pin, owner 19.12): the owner's pin — HQ never closes a pinned chat. */
  pin?: { pinned: boolean; toggle: () => void }
}

export function HqPlusCloseChat({
  closer,
  name
}: {
  closer: HqPlusChatCloser
  name: string
}): React.JSX.Element {
  const [asking, setAsking] = useState(false)
  if (asking) {
    return (
      <span className="hqp-confirm" role="group" aria-label={name}>
        <span>
          {closer.mates
            ? translate(
                'auto.hqPlus.closeTerminalMates',
                'Closes the terminal tab with {{count}} more agents — close?',
                { count: closer.mates }
              )
            : closer.terminal
              ? translate('auto.hqPlus.closeTerminalWorking', 'Agent is working — close terminal?')
              : translate('auto.hqPlus.closeWorking', 'Chat is working — close?')}
        </span>
        <button
          type="button"
          className="hqp-link"
          onClickCapture={dropDoubleClick}
          onClick={closer.close}
        >
          {translate('auto.hqPlus.closeChat.confirm', 'Close')}
        </button>
        <button
          type="button"
          className="hqp-link"
          data-ghost="true"
          onClick={() => setAsking(false)}
        >
          {translate('auto.hqPlus.closeChat.cancel', 'Cancel')}
        </button>
      </span>
    )
  }
  return (
    <>
      {closer.pin && !closer.dismiss ? (
        <button
          type="button"
          className="hqp-x hqp-pin"
          data-pinned={closer.pin.pinned ? 'true' : undefined}
          aria-pressed={closer.pin.pinned}
          aria-label={
            closer.pin.pinned
              ? translate('auto.hqPlus.unpinChat.label', 'Unpin chat {{name}}', { name })
              : translate('auto.hqPlus.pinChat.label', 'Pin chat {{name}}', { name })
          }
          title={
            closer.pin.pinned
              ? translate('auto.hqPlus.unpinChat.title', 'Unpin chat')
              : translate('auto.hqPlus.pinChat.title', 'Pin chat — HQ never closes it')
          }
          onClick={closer.pin.toggle}
        >
          <Pin size={12} fill={closer.pin.pinned ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        className="hqp-x"
        aria-label={
          closer.dismiss
            ? translate('auto.hqPlus.dismissCard', 'Dismiss card')
            : closer.terminal
              ? translate('auto.hqPlus.closeTerminal.label', 'Close terminal {{name}}', { name })
              : translate('auto.hqPlus.closeChat.label', 'Close chat {{name}}', { name })
        }
        title={
          closer.dismiss
            ? translate(
                'auto.hqPlus.dismissCard.title',
                'Hide this card (the chat is already closed)'
              )
            : closer.terminal
              ? translate('auto.hqPlus.closeTerminal.title', 'Close terminal session')
              : translate('auto.hqPlus.closeChat.title', 'Close chat (stays in History)')
        }
        onClickCapture={dropDoubleClick}
        onClick={() => (closer.working || closer.mates ? setAsking(true) : closer.close())}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </>
  )
}
