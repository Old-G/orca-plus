import { cn } from '@/lib/class-names'
import { hqPlusStamp } from '../../../../../../shared/hq-plus-stamp'
import type { LeadSummary } from '../../../../../../shared/agent-session/requests/lead-summary-pin'

/** Custom build (lead-summary-pin): the line under a lead's summary — its newest answer and when. */
export function LeadNewerAnswer({
  summary,
  className
}: {
  summary: LeadSummary | undefined
  className?: string
}): React.JSX.Element | null {
  const newer = summary?.newer
  if (!newer) {
    return null
  }
  return (
    <span className={cn('min-w-0 truncate', className)} title={newer.text}>
      <span className="tabular-nums">{hqPlusStamp(newer.at)}</span> ·{' '}
      {newer.text.replace(/\*\*|`/g, '')}
    </span>
  )
}
