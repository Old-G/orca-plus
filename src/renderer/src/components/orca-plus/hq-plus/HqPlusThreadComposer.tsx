// Custom build (hq-plus-ui): with one thread on view, the bottom field writes into that thread's chat
// (its address, else its session), as the prototype does; with the whole log on view it is Ask HQ.
import { useId, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusMovedWords } from '../../../../../shared/hq-plus-question'
import { HqPlusMovedDraft } from '../../../../../shared/hq-plus-views/HqPlusMovedDraft'
import { HqPlusComposer } from './HqPlusComposer'
import { replyOnHqPlusCard, sendIntoHqPlusChat, type HqPlusChatTarget } from './hq-plus-actions'
import { useHqPlusThreadDraft } from './use-hq-plus-thread-draft'

export function HqPlusThreadComposer({
  target,
  openQuestion,
  question = openQuestion,
  label,
  hqPath,
  showTo = true,
  threadKey = null,
  onSent
}: {
  target: HqPlusChatTarget
  /** Custom build (hq-plus-map): false where the card already names the chat right under the box. */
  showTo?: boolean
  /** The thread on view, null in a chat's card: both may be on view, and each keeps its own words. */
  threadKey?: string | null
  /** The thread's question still open: the words answer it, so its card folds with them. */
  openQuestion: HqPlusCard | null
  /** What the chat asks now, also where the words go as a plain message: the chat reads them as its answer. */
  question?: HqPlusCard | null
  label: string
  hqPath: string | null
  onSent: () => void
}): React.JSX.Element {
  const inputId = useId()
  const draft = useHqPlusThreadDraft(
    threadKey ? `thread:${threadKey}` : `card:${target.sessionId ?? target.address ?? label}`,
    question
  )
  // Custom build (hq-plus-ui-v3): what just went out, until the chat answers and the card moves on.
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const send = (): void => {
    const words = draft.text.trim()
    if (draft.busy || draft.moved || !words) {
      return
    }
    setError(null)
    void draft
      .send((text) =>
        openQuestion
          ? replyOnHqPlusCard(openQuestion, text, hqPath)
          : sendIntoHqPlusChat(target, text, hqPath)
      )
      .then((result) => {
        if (result?.ok) {
          setSent(words)
          onSent()
        } else if (result) {
          setError(result.message)
        }
      })
  }
  const moved = draft.moved ? hqPlusMovedWords(question, translate) : null
  return (
    <div>
      {moved ? <HqPlusMovedDraft {...moved} onAdopt={draft.adopt} /> : null}
      <HqPlusComposer
        id={inputId}
        label={translate('auto.hqPlus.threadInput', 'Write to this thread')}
        value={draft.text}
        busy={draft.busy}
        canSend={!draft.moved}
        placeholder={translate('auto.hqPlus.threadInputHint', 'Write to {{thread}}…', {
          thread: label
        })}
        to={showTo ? (target.address ?? label) : null}
        sendLabel={translate('auto.hqPlus.send', 'Send')}
        className="hqp-thread-input"
        onChange={draft.setText}
        onSubmit={send}
      />
      {error ? <p className="hqp-error">{error}</p> : null}
      {sent && !error ? (
        <p className="hqp-sent">
          {translate('auto.hqPlus.sent', 'Sent')}: {sent}
        </p>
      ) : null}
    </div>
  )
}
