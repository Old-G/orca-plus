// Custom build (hq-feed-mechanical T1): «Activity» — a small scrolling block over «Waiting for you» that
// says what the router did with 👾/🆕 cards, where replies went and what left through Approve.
import { useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { hqPlusActivityRows, type HqPlusActivityRow } from './hq-plus-activity'

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function textOf(row: HqPlusActivityRow): string {
  const project = row.project?.trim()
  return project && !row.text.includes(`(${project})`) ? `${row.text} (${project})` : row.text
}

export function HqPlusActivityLog({
  items,
  openChat
}: {
  items: readonly HqPlusLogItem[]
  /** The click opens the chat of the line, if it is still open. */
  openChat: (sessionId: string | null) => (() => void) | null
}): React.JSX.Element {
  const rows = useMemo(() => hqPlusActivityRows(items), [items])
  return (
    <section
      className="hqb-activity"
      aria-label={translate('auto.hqPlus.activity.label', 'Activity')}
    >
      <h4 className="hqb-activity-h">{translate('auto.hqPlus.activity.title', 'Activity')}</h4>
      {rows.length === 0 ? (
        <p className="hqp-empty hqp-quiet">
          {translate('auto.hqPlus.activity.empty', 'nothing yet')}
        </p>
      ) : (
        <ol className="hqb-activity-list scrollbar-sleek">
          {rows.map((row) => {
            const open = openChat(row.sessionId)
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className="hqb-activity-row"
                  title={textOf(row)}
                  data-open={open ? 'true' : undefined}
                  disabled={!open}
                  onClick={() => open?.()}
                >
                  <span className="mk" aria-hidden="true">
                    {row.mark}
                  </span>
                  <span className="tm">{timeOf(row.at)}</span>
                  <span className="tx">{textOf(row)}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
