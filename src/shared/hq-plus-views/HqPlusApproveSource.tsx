// Custom build (hq-approve-source, U5): «What came in» above a held reply — the whole message it
// answers (who, where, when, text, link), so the owner reads the question beside the answer without
// opening Slack. The text follows the card's one text rule: 13.5 / 1.5, scrolls inside, never clipped.
import type { JSX } from 'react'
import type { OutgoingSourceMessage } from '../outgoing-approval/outgoing-approval-bell'
import type { HqPlusApproveControls, HqPlusApproveWords } from './hq-plus-approve-controls'

export function HqPlusApproveSource({
  source,
  words,
  icons,
  onOpenLink
}: {
  source: OutgoingSourceMessage | null | undefined
  words: HqPlusApproveWords
  icons: HqPlusApproveControls['icons']
  onOpenLink: (url: string) => void
}): JSX.Element | null {
  if (!source || !source.text.trim()) {
    return null
  }
  const who = [source.author, source.where].filter(Boolean).join(' · ')
  return (
    <section
      className="flex flex-col gap-1 rounded-md border border-border/60 px-2 py-1.5"
      aria-label={words.source}
      data-approval-source="true"
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium">{words.source}</span>
        <span className="min-w-0 flex-1 truncate" title={who}>
          {who}
        </span>
        <span className="shrink-0">{words.ago(source.at)}</span>
        {source.link ? (
          <button
            type="button"
            className="shrink-0 hover:text-foreground"
            title={words.sourceOpen}
            aria-label={words.sourceOpen}
            onClick={() => onOpenLink(source.link ?? '')}
          >
            <icons.open className="size-3" aria-hidden />
          </button>
        ) : null}
      </div>
      <p className="scrollbar-sleek max-h-[40vh] overflow-auto font-sans text-[13.5px] leading-[1.5] whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
        {source.text}
      </p>
    </section>
  )
}
