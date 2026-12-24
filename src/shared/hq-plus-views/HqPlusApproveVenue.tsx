// Custom build (outgoing-venue): on an approval card, the other places the message could go — the
// ClickUp task instead of Slack (or Slack instead of the task), or a thread this chat already has in the
// channel. The owner picks; nothing moves on its own.
import type { JSX } from 'react'
import type { OutgoingApprovalOptions } from '../outgoing-approval/outgoing-approval-options'
import type { HqPlusApproveControls, HqPlusApproveWords } from './hq-plus-approve-controls'

export function HqPlusApproveVenue({
  options,
  threadTs,
  busy,
  words,
  icons,
  Button,
  onThread,
  onMove
}: {
  options: OutgoingApprovalOptions
  threadTs: string | null
  busy: boolean
  words: HqPlusApproveWords
  icons: HqPlusApproveControls['icons']
  Button: HqPlusApproveControls['Button']
  onThread: (ts: string | null) => void
  onMove: (to: 'clickup' | 'slack') => void
}): JSX.Element | null {
  const { move, threads } = options
  if (!move && threads.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-1">
      {threads.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
          aria-label={words.threads}
        >
          <icons.threads className="size-3 shrink-0" aria-hidden />
          <span>{words.intoThread}</span>
          {threads.map((thread) => (
            <Button
              key={thread.ts}
              type="button"
              size="xs"
              disabled={busy}
              variant={threadTs === thread.ts ? 'secondary' : 'ghost'}
              title={thread.said}
              onClick={() => onThread(threadTs === thread.ts ? null : thread.ts)}
            >
              <span className="max-w-48 truncate">{thread.said || words.ago(thread.at)}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {move ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            title={move.task?.name ?? undefined}
            onClick={() => onMove(move.to)}
          >
            <icons.move />
            {move.to === 'clickup' ? words.moveToTask(move.task.id) : words.moveToSlack}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
