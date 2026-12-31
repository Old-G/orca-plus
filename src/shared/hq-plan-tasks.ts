// Custom build (P1 26.12): every row of a Lead's plan for the Progress screen, with its project. Same tables as
// hqPlanRows, other ids: hqPlanRows decides which chats close and must not see «1», «retro» or moved rows.
import { hqPlanRowDone, hqPlanTables } from './hq-plan-rows'

export type HqPlanTask = {
  id: string
  task: string
  /** The Project and Chat cells as written; '' when the table has no such column. */
  project: string
  chat: string
  status: string
}

// Why no comma or dash: «T1–T4, T6» is a pointer to rows moved away, not a task.
const TASK_ID = /^[\p{L}\p{N}][^,\u2013\u2014]*$/u
const MOVED_TEXT = /\s*\u2192 decisions\.md#\S+$/

function tasksOf(tables: ReturnType<typeof hqPlanTables>): HqPlanTask[] {
  return tables.flatMap(({ columns, rows }) =>
    rows
      .filter((row) => TASK_ID.test(row[0] ?? ''))
      .map((row) => {
        const cell = (index: number): string => (row[index] ?? '').replaceAll('\\|', '|')
        return {
          id: row[0],
          task: cell(columns.task).replace(MOVED_TEXT, ''),
          project: cell(columns.project),
          chat: cell(columns.chat),
          status: cell(columns.status)
        }
      })
  )
}

/** Every row as the tables have it; an id in two tables comes twice. */
export function hqPlanTaskRows(planText: string): HqPlanTask[] {
  return tasksOf(hqPlanTables(planText))
}

/** The plan's rows after the closed ones moved out of it (`closedTexts`). A row in several is the last one's. */
export function hqPlanTasks(planText: string, closedTexts: readonly string[] = []): HqPlanTask[] {
  const plan = hqPlanTables(planText)
  const columns = plan.at(-1)?.columns ?? null
  // Why only finished ones: an archive also keeps replaced plans, whose open rows nobody works on.
  const closed = closedTexts
    .flatMap((text) => tasksOf(hqPlanTables(text, columns)))
    .filter((task) => hqPlanRowDone(task.status))
  return [...new Map([...closed, ...tasksOf(plan)].map((task) => [task.id, task])).values()]
}
