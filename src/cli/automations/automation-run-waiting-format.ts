import type { AutomationRun } from '#shared/automations/history/automation-run'
import { terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'

const WAITING_LABEL = {
  permission: 'waiting on a permission prompt',
  question: 'waiting on a question',
  quiet: 'no output'
} as const

export function formatAutomationRunWaitingDetail(
  waiting: NonNullable<AutomationRun['waiting']>
): string {
  const date = new Date(waiting.since)
  const since = Number.isFinite(date.getTime()) ? ` since ${date.toISOString()}` : ''
  const safeWhat =
    waiting.on !== 'quiet' && waiting.what
      ? terminalSafeLine(waiting.what).replaceAll(/\s+/g, ' ').trim()
      : ''
  const what = safeWhat ? `: ${safeWhat}` : ''
  const label = waiting.approveCard ? 'waiting for Approve' : WAITING_LABEL[waiting.on]
  return `${label}${since}${what}`
}

export function formatAutomationRunWaiting(
  status: string,
  waiting: NonNullable<AutomationRun['waiting']>
): string {
  return `${status}, ${formatAutomationRunWaitingDetail(waiting)}`
}
