import { readFileSync, statSync } from 'node:fs'
import { hqPlanRowDone, type HqPlanRow } from '../../../shared/hq-plan-rows'
import { parseHqWorkPlan } from '../../../shared/hq-work-plan'

export type PlanDecision = { at: number | null; text: string }
export type WorkPlan = {
  /** Its own goal line; most plans have none and go by the owner's words. */
  goal: string | null
  open: HqPlanRow[]
  done: HqPlanRow[]
  /** The newest first; lines without a date come last. */
  decisions: PlanDecision[]
  changedAt: number
}

// Goal: … / Цель: …
const GOAL = /^(?:\u0426\u0435\u043b\u044c|Goal):[ \t]*(.+)$/m
const TIME = String.raw`(?:\s+(?<hour>\d{2}):(?<minute>\d{2}))?`
const DATED = [
  new RegExp(String.raw`^\W*(?<day>\d{2})\.(?<month>\d{2})(?:\.(?<year>\d{4}))?(?!\d)${TIME}`),
  new RegExp(String.raw`^\W*(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})${TIME}`)
]

/** `24.12 03:20 …` or `2026-12-24 03:20 …` as a moment. A date without a year takes it from the plan's name;
 *  a month before the plan's is the next year. */
function decidedAt(line: string, key: string): number | null {
  const date = DATED.map((form) => form.exec(line)?.groups).find(Boolean)
  if (!date) {
    return null
  }
  const [startYear, startMonth] = key.split('-').map(Number)
  const month = Number(date.month)
  const year = Number(date.year ?? (startYear || 1970) + (month < (startMonth || 1) ? 1 : 0))
  return new Date(
    year,
    month - 1,
    Number(date.day),
    Number(date.hour ?? 0),
    Number(date.minute ?? 0)
  ).getTime()
}

/** The plan as it stands in its file now; null when the file is gone or is no longer a plan. */
export function readWorkPlan(path: string | null, key: string | null): WorkPlan | null {
  if (!path || !key) {
    return null
  }
  let text: string
  let changedAt: number
  try {
    text = readFileSync(path, 'utf8')
    // Why after: an edit in between makes the plan look newer, never older.
    changedAt = statSync(path).mtimeMs
  } catch {
    return null
  }
  const plan = parseHqWorkPlan(key, text)
  return (
    plan && {
      changedAt,
      goal: GOAL.exec(text)?.[1]?.trim() ?? null,
      open: plan.rows.filter((row) => !hqPlanRowDone(row.status)),
      done: plan.rows.filter((row) => hqPlanRowDone(row.status)),
      decisions: plan.decisions
        .map((line) => ({ at: decidedAt(line, key), text: line }))
        // Why: a compacted plan keeps a line that only says where the older decisions went.
        .filter((line) => line.at !== null || !line.text.includes('decisions.md'))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    }
  )
}
