// Custom build (P1 26.12): every row of a Lead's plan for the Progress screen, with its project. A separate
// reader because hqPlanRows decides which chats close: it must not start seeing «1», «retro» or moved rows.
import { hqPlanRowDone, hqTableCells, isHqTableSeparator } from './hq-plan-rows'

export type HqPlanTask = {
  id: string
  task: string
  /** The Project and Chat cells as written; '' when the table has no such column. */
  project: string
  chat: string
  status: string
}

type Columns = { width: number; task: number; project: number; chat: number; status: number }

const HASH_HEAD = /^\W*(?:#|id|\u2116)\W*$/i
// Why no comma or dash: «T1–T4, T6» is a pointer to rows moved away, not a task.
const TASK_ID = /^[\p{L}\p{N}][^,\u2013\u2014]*$/u
const MOVED_TEXT = /\s*\u2192 decisions\.md#\S+$/

function columnsOf(head: string[]): Columns | null {
  const find = (name: RegExp): number => head.findIndex((cell) => name.test(cell))
  const status = find(/status|\u0441\u0442\u0430\u0442\u0443\u0441/i)
  const chat = find(/\b(?:chat)\b|^\u0447\u0430\u0442$/i)
  if (status === -1 && chat === -1) {
    return null
  }
  const task = find(/task|\u0437\u0430\u0434\u0430\u0447/i)
  return {
    width: head.length,
    task: task === -1 ? 1 : task,
    project: find(/^(?:project|\u043f\u0440\u043e\u0435\u043a\u0442)/i),
    chat,
    status
  }
}

function tableBlocks(text: string): string[][][] {
  const blocks: string[][][] = []
  let block: string[][] | null = null
  for (const line of text.split('\n')) {
    if (!line.trimStart().startsWith('|')) {
      block = null
      continue
    }
    if (!block) {
      block = []
      blocks.push(block)
    }
    block.push(hqTableCells(line))
  }
  return blocks
}

function tasksIn(text: string, planColumns: Columns | null) {
  let columns = planColumns
  const tasks: HqPlanTask[] = []
  for (const block of tableBlocks(text)) {
    const headed = HASH_HEAD.test(block[0][0] ?? '')
    const own = headed ? columnsOf(block[0]) : columns
    if (!own || (!headed && block[1] && isHqTableSeparator(block[1]))) {
      continue
    }
    columns = own
    for (const row of headed ? block.slice(1) : block) {
      const id = row[0] ?? ''
      // Why width - 1: rows moved without their header may miss the last column; a narrower one is not a row.
      if (!TASK_ID.test(id) || (!headed && row.length < own.width - 1)) {
        continue
      }
      const cell = (index: number): string => (row[index] ?? '').replaceAll('\\|', '|')
      tasks.push({
        id,
        task: cell(own.task).replace(MOVED_TEXT, ''),
        project: cell(own.project),
        chat: cell(own.chat),
        status: cell(own.status)
      })
    }
  }
  return { tasks, columns }
}

/** The plan's rows after the closed ones moved out of it (`closedTexts`). A row in several is the last one's. */
export function hqPlanTasks(planText: string, closedTexts: readonly string[] = []): HqPlanTask[] {
  const plan = tasksIn(planText, null)
  // Why only finished ones: an archive also keeps replaced plans, whose open rows nobody works on.
  const closed = closedTexts
    .flatMap((text) => tasksIn(text, plan.columns).tasks)
    .filter((task) => hqPlanRowDone(task.status))
  return [...new Map([...closed, ...plan.tasks].map((task) => [task.id, task])).values()]
}
