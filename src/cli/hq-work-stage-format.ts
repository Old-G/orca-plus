// Custom build (hq-work-stages, P2): what `orca hq task-event stage` tells the chat.
import type { HqWorkStageResult } from '../shared/hq-work-stage'

export function formatHqWorkStage({ status, record }: HqWorkStageResult): string {
  const name = record.task ? `${record.work}:${record.task}` : record.work
  const parts = [
    `${name}: ${record.stage}`,
    record.partial && `not finished: ${record.partial}`,
    record.evidence,
    record.report
  ].filter(Boolean)
  return `${parts.join(' · ')}${status === 'duplicate' ? ' (already recorded, nothing added)' : ''}`
}
