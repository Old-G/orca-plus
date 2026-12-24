// Custom build (router v2 T1, owner 28.11): «Work: X» on an approval card — the work (a task's chain of
// chats) an answer to this message will be routed to. Approve confirms it; a pick here rebinds it.
import type { JSX } from 'react'
import type { OutgoingWorkOptions } from '../outgoing-approval/outgoing-approval-options'
import type { HqPlusApproveControls, HqPlusApproveWords } from './hq-plus-approve-controls'

export function HqPlusApproveWork({
  work,
  selected,
  busy,
  words,
  icons,
  Button,
  onSelect
}: {
  work: OutgoingWorkOptions | null | undefined
  selected: string | null
  busy: boolean
  words: HqPlusApproveWords
  icons: HqPlusApproveControls['icons']
  Button: HqPlusApproveControls['Button']
  onSelect: (id: string | null) => void
}): JSX.Element | null {
  if (!work || work.choices.length === 0) {
    return null
  }
  const active = selected ?? work.current
  return (
    <div
      className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
      aria-label={words.workChoices}
    >
      <icons.work className="size-3 shrink-0" aria-hidden />
      <span>{words.work}</span>
      {work.choices.map((choice) => (
        <Button
          key={choice.id}
          type="button"
          size="xs"
          disabled={busy}
          variant={active === choice.id ? 'secondary' : 'ghost'}
          aria-pressed={active === choice.id}
          title={choice.why}
          onClick={() => onSelect(choice.id === work.current ? null : choice.id)}
        >
          <span className="max-w-48 truncate">{choice.title}</span>
          {choice.id === work.current && work.suggested ? (
            <span className="text-[10px] opacity-70">{words.workSuggested}</span>
          ) : null}
        </Button>
      ))}
    </div>
  )
}
