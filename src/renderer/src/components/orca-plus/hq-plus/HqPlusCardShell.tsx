// Custom build (hq-plus-card-shell): the Mac's side of the cards' one shell (shared/hq-plus-views) — its
// chat names, Brain links and words — and the one way a card runs what is pressed.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { HqPlusBadge } from '../../../../../shared/hq-plus-kinds'
import {
  HqPlusCardFold as SharedFold,
  HqPlusCardHead as SharedHead,
  HqPlusCardShell as SharedShell,
  type HqPlusCardButton,
  type HqPlusCardShellProps
} from '../../../../../shared/hq-plus-views/HqPlusCardShell'
import { HqPlusText } from './HqPlusText'
import { HqPlusChatName, type HqPlusChatRef } from './HqPlusChatName'
import { hqPlusSourceLabel } from './hq-plus-source-label'
import type { HqPlusLinkClick } from './hq-plus-link-open'
import type { HqPlusResult } from './hq-plus-actions'

export {
  HqPlusCardButtons,
  type HqPlusCardButton
} from '../../../../../shared/hq-plus-views/HqPlusCardShell'

/** Where a card came from — the Slack thread, ClickUp task or MR — as «Slack ↗». */
export function hqPlusSourceButton(
  url: string,
  onOpen: (url: string, event?: HqPlusLinkClick) => void
): HqPlusCardButton {
  return {
    id: 'source',
    label: `${hqPlusSourceLabel(url)} ↗`,
    ghost: true,
    onClick: (event) => onOpen(url, event)
  }
}

export function HqPlusCardSource({
  url,
  onOpen
}: {
  url: string
  onOpen: (url: string, event?: HqPlusLinkClick) => void
}): React.JSX.Element {
  return (
    <button type="button" className="hqp-link hqp-source" onClick={(event) => onOpen(url, event)}>
      {hqPlusSourceLabel(url)} ↗
    </button>
  )
}

export function HqPlusCardHead({
  chat,
  onOpenChat = null,
  ...parts
}: {
  badges: readonly HqPlusBadge[]
  lead: React.ReactNode
  chat: HqPlusChatRef | null
  onOpenChat?: (() => void) | null
  when: string
  extra?: React.ReactNode
  right?: React.ReactNode
}): React.JSX.Element {
  return <SharedHead {...parts} chat={<HqPlusChatName chat={chat} onOpen={onOpenChat} />} />
}

export function HqPlusCardFold({
  line,
  ...parts
}: {
  line: string
  done: string | null
  onOpen: () => void
}): React.JSX.Element {
  return <SharedFold {...parts} line={<HqPlusText text={line} maxLines={1} />} />
}

export function HqPlusCardShell(props: HqPlusCardShellProps): React.JSX.Element {
  return <SharedShell {...props} collapse={translate('auto.hqPlus.collapseCard', 'Collapse')} />
}

/**
 * One way a card runs what a button or the reply box asks: one action at a time, the pressed button
 * marked while it works, a failure shown on the card; `onDone` runs after a success, with the pressed
 * button's key.
 */
export function useHqPlusRun(
  onDone: (key: string | null) => void,
  /** Custom build (hq-plus-instant): undoes what the card showed before the action came back. */
  onFailed?: (key: string | null, message: string) => void
): {
  busy: boolean
  pending: string | null
  error: string | null
  run: (action: () => Promise<HqPlusResult>, key?: string | null) => void
} {
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<HqPlusResult>, key: string | null = null): void => {
    if (busy) {
      return
    }
    setBusy(true)
    setPending(key)
    setError(null)
    void action()
      .then((result) => {
        if (result.ok) {
          onDone(key)
        } else {
          onFailed?.(key, result.message)
          setError(result.message)
        }
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause)
        onFailed?.(key, message)
        setError(message)
      })
      .finally(() => {
        setBusy(false)
        setPending(null)
      })
  }
  return { busy, pending, error, run }
}
