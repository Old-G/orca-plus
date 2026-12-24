// Custom build (hq-feed-mechanical T1; hq-board-fold 02.12): «Activity» — the top block of the Board's column:
// what the router did with 👾/🆕 cards, where replies went and what left through Approve. A line with a chat
// opens that chat on the right and shows the message there; a line that went nowhere opens the Router.
// The block's title line is its fold (HqPlusFold), so the list here has none.
import { useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { hqPlusActivityRows, type HqPlusActivityRow } from '../../../../../shared/hq-plus-activity'
import { hqPlusRevealInChat } from './hq-plus-reveal'

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function textOf(row: HqPlusActivityRow): string {
  const project = row.project?.trim()
  return project && !row.text.includes(`(${project})`) ? `${row.text} (${project})` : row.text
}

export function HqPlusActivityLog({
  items,
  openChat,
  openRouter
}: {
  items: readonly HqPlusLogItem[]
  /** The click opens the chat of the line, if it is still open or can come back. */
  openChat: (sessionId: string | null) => (() => void) | null
  /** A router line with no chat (it did not go) opens the Router, where the card is. */
  openRouter?: () => void
}): React.JSX.Element {
  const rows = useMemo(() => hqPlusActivityRows(items), [items])
  if (rows.length === 0) {
    return (
      <p className="hqp-empty hqp-quiet">
        {translate('auto.hqPlus.activity.empty', 'nothing yet')}
      </p>
    )
  }
  return (
    <ol
      className="hqb-activity-list scrollbar-sleek"
      aria-label={translate('auto.hqPlus.activity.label', 'Activity')}
    >
      {rows.map((row) => {
        const chat = openChat(row.sessionId)
        const router = !chat && row.mark === '👾' && !row.sessionId ? (openRouter ?? null) : null
        const text = textOf(row)
        const go = chat
          ? (): void => {
              chat()
              hqPlusRevealInChat(row.reveal ?? row.text, row.reveal !== null)
            }
          : router
        return (
          <li key={row.id}>
            <button
              type="button"
              className="hqb-activity-row"
              title={text}
              data-open={go ? 'true' : undefined}
              disabled={!go}
              onClick={() => go?.()}
            >
              <span className="mk" aria-hidden="true">
                {row.mark}
              </span>
              <span className="tm">{timeOf(row.at)}</span>
              <span className="tx">{text}</span>
              {go ? (
                <span className="go" aria-hidden="true">
                  {chat ? 'chat ›' : 'router ›'}
                </span>
              ) : null}
            </button>
          </li>
        )
      })}
    </ol>
  )
}
