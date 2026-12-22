// Custom build (board-lead-full-text, owner 22.12: «the text is still cut, I need a way to open it and read
// it whole»): two lines under a lead, and all of it in place on a press.
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import {
  hqBoardPartsAtHand,
  readHqBoardFullText,
  type HqBoardFullPart
} from '../../../../../shared/hq-board-full-text'
import type { HqBoardRowText } from '../../../../../shared/hq-board-row-text'
import { hqPlusStamp } from '../../../../../shared/hq-plus-stamp'
import { NativeChatMarkdown } from '../../native-chat/markdown/NativeChatMarkdown'
import { HqPlusFoldBox, useHqPlusFoldSwap } from './hq-plus-fold-swap'
import { hqPlusChatReader, hqPlusOpenLeadRows } from './hq-plus-lead-full-read'

const labelOf = (kind: HqBoardFullPart['kind']): string =>
  kind === 'summary'
    ? translate('auto.hqPlus.board.summary', 'Summary')
    : kind === 'new'
      ? translate('auto.hqPlus.board.newAnswer', 'New')
      : translate('auto.hqPlus.board.lastAnswer', 'Last answer')

export function useHqPlusLeadText({
  rowKey,
  name,
  sessionId,
  summaryItemId,
  hasAsk,
  under
}: {
  rowKey: string
  name: string
  /** Null for a row that is not a lead's chat on the board. */
  sessionId: string | null
  summaryItemId: string | null
  /** «Your move» stands under the lines, so the summary keeps one and the newest answer waits for the press. */
  hasAsk: boolean
  under: Pick<HqBoardRowText, 'summary' | 'newer'>
}): {
  /** The folded lines, inside the row's own button; null while only the whole text is drawn. */
  lines: React.ReactNode
  toggle: React.ReactNode
  full: React.ReactNode
} {
  const { summary, newer } = under
  const id = useId()
  const row = useSyncExternalStore(hqPlusOpenLeadRows.subscribe, () =>
    hqPlusOpenLeadRows.get(rowKey)
  )
  const isOpen = !!row && !!sessionId
  // The folded lines stay until the text is read, so the row changes height once.
  const shown = isOpen && (row.parts !== null || row.failed)
  const swap = useHqPlusFoldSwap(shown)
  // A closed row forgets its text, which must stay drawn while the row folds.
  const [lastRow, setLastRow] = useState(row)
  if (shown && lastRow !== row) {
    setLastRow(row)
  }
  const drawn = shown ? row : lastRow
  const linesDrawn = !shown || swap.moving
  const summaryLine = useRef<HTMLSpanElement>(null)
  const newerLine = useRef<HTMLSpanElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const lines = [summaryLine.current, newerLine.current].filter((line) => line !== null)
    if (!sessionId || lines.length === 0) {
      return
    }
    const measure = (): void =>
      setCut(lines.some((line) => line.scrollHeight > line.clientHeight + 1))
    const observer = new ResizeObserver(measure)
    lines.forEach((line) => observer.observe(line))
    measure()
    return () => observer.disconnect()
  }, [sessionId, linesDrawn, summary, newer?.text, hasAsk])

  const version = JSON.stringify([summaryItemId, summary, newer])
  const want = {
    version,
    read: () => readHqBoardFullText(hqPlusChatReader(sessionId ?? ''), summaryItemId)
  }
  useEffect(() => {
    if (isOpen) {
      hqPlusOpenLeadRows.follow(rowKey, want)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `want` is new each render; `version` names it.
  }, [isOpen, rowKey, version])

  const label = shown
    ? translate('auto.hqPlus.board.showLess', 'Show less')
    : translate('auto.hqPlus.board.showAll', 'Show all')
  return {
    lines:
      linesDrawn && (summary || newer) ? (
        <HqPlusFoldBox ref={swap.folded} open={!shown} moving={swap.moving}>
          {summary ? (
            <span
              ref={summaryLine}
              className="hqw-detail hqw-summary"
              data-alone={newer || hasAsk ? undefined : 'true'}
              title={summary}
            >
              {summary}
            </span>
          ) : null}
          {newer && !hasAsk ? (
            <span ref={newerLine} className="hqw-detail hqw-newer" title={newer.text}>
              {newer.text}
            </span>
          ) : null}
        </HqPlusFoldBox>
      ) : null,
    toggle:
      sessionId && (isOpen || swap.moving || (summary && (cut || (hasAsk && newer)))) ? (
        <button
          type="button"
          className="hqp-link hqw-whole"
          aria-expanded={shown}
          aria-controls={shown ? id : undefined}
          aria-busy={isOpen && !shown ? true : undefined}
          aria-label={`${label} · ${name}`}
          onClick={() =>
            isOpen
              ? hqPlusOpenLeadRows.close(rowKey)
              : hqPlusOpenLeadRows.open(rowKey, want, swap.moving ? lastRow : undefined)
          }
        >
          {label}
        </button>
      ) : null,
    full:
      drawn && (shown || swap.moving) ? (
        <HqPlusFoldBox ref={swap.whole} open={shown} moving={swap.moving}>
          <div id={id} className="hqw-full">
            {(drawn.parts ?? hqBoardPartsAtHand(under)).map((part) => (
              <section key={part.kind}>
                <div className="hqw-full-h">
                  {labelOf(part.kind)}
                  {part.at === null ? null : (
                    <span className="tabular-nums"> · {hqPlusStamp(part.at)}</span>
                  )}
                </div>
                <NativeChatMarkdown variant="document" className="hqp-md" content={part.text} />
              </section>
            ))}
            {drawn.failed ? (
              <div className="hqw-full-h" role="status">
                {translate(
                  'auto.hqPlus.board.fullUnread',
                  'The chat could not be read just now, so this may not be all of it.'
                )}
              </div>
            ) : null}
          </div>
        </HqPlusFoldBox>
      ) : null
  }
}
