import { hqPlanRowDone } from '../../../shared/hq-plan-rows'

export type BriefRow = {
  id: string
  task: string
  status: string
  done: boolean
  /** The command that says whether the row is done; null = the plan names none. */
  check: string | null
}
/** What a work was asked for, as its plan writes it. */
export type WorkBrief = {
  goal: string | null
  rows: BriefRow[]
  leavesOut: string[]
  /** The sum of the rows' budgets; null when no row has one. */
  budget: number | null
  stops: string[]
}
export type BriefGap = 'goal' | 'criteria' | 'leavesOut' | 'limit' | 'stops'

// Goal; not included, not taking, do not touch, out of scope; stop, stop points.
const GOAL = /^\u0446\u0435\u043b\u044c(?: \u044d\u0442\u0430\u043f\u0430)?$|^goal$/iu
const LEAVES_OUT =
  /^(?:\u043d\u0435 \u0432\u0445\u043e\u0434\p{L}*|\u043d\u0435 \u0431\u0435\u0440[\u0435\u0451]\u043c|\u043d\u0435 \u0442\u0440\u043e\u0433\u0430\p{L}*|\u0447\u0435\u0433\u043e \u043d\u0435 \u0434\u0435\u043b\u0430\u0435\u043c|\u0447\u0443\u0436\u0438\u0435 \u043f\u043b\u0430\u043d\u044b(?: \u043d\u0435 \u0442\u0440\u043e\u0433\u0430\u0442\u044c)?|out of scope|not included|do not touch)(?!\p{L})/iu
const STOPS = /^(?:\u0441\u0442\u043e\u043f|stop)(?![\p{Ll}])/iu
const STATUS = /status|\u0441\u0442\u0430\u0442\u0443\u0441/i
const MAX_ITEMS = 12
const ITEM_CHARS = 400

const clean = (text: string): string =>
  text
    .replace(/^[-*]\s+/, '')
    .replaceAll('**', '')
    .trim()

/** The text under a name, written as «Name: text» or as a heading with lines below it. */
function told(lines: readonly string[], name: RegExp): string[] {
  const found: string[] = []
  for (const [index, raw] of lines.entries()) {
    const heading = /^#{2,4}\s+(.+)$/.exec(raw)
    if (heading) {
      if (name.test(clean(heading[1]!).replace(/:$/, ''))) {
        const rest = lines.slice(index + 1)
        const end = rest.findIndex((line) => /^#{1,4}\s/.test(line))
        found.push(...rest.slice(0, end === -1 ? undefined : end).map(clean))
      }
      continue
    }
    const line = clean(raw)
    const colon = line.indexOf(':')
    if (!raw.startsWith('|') && colon > 0 && colon < 60 && name.test(line.slice(0, colon))) {
      found.push(line.slice(colon + 1).trim())
    }
  }
  return found
    .filter((line) => line !== '' && !line.startsWith('|'))
    .map((line) => line.slice(0, ITEM_CHARS))
    .slice(0, MAX_ITEMS)
}

const cells = (line: string): string[] =>
  line
    .trim()
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim())

// «T1», «7», «T1 (DEV-1)», «T3+». Service rows start with a small letter («retro») and nobody checks them.
const ROW_ID = /^[A-Z0-9][^\s(,/\\]*/
type TableRow = { id: string; task: string; status: string; check: string; budget: string }

/** The plan's table: the first one with `#` and a status column. Why not `hqPlanRows`: it drops rows numbered
 *  «7» or «T1 (DEV-1)», so a finished work looked like one nobody reported, and it reads no Check or budget. */
function tableRows(lines: readonly string[]): TableRow[] {
  const start = lines.findIndex((line) => {
    const head = cells(line)
    return head[0] === '#' && head.some((cell) => STATUS.test(cell))
  })
  if (start === -1) {
    return []
  }
  const head = cells(lines[start]!)
  const column = (name: RegExp): number => head.findIndex((cell) => name.test(cell))
  const at = {
    task: column(/task|\u0437\u0430\u0434\u0430\u0447/i),
    status: column(STATUS),
    check: column(/^(?:check|\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430)/i),
    budget: column(/^(?:budget|\u0431\u044e\u0434\u0436\u0435\u0442)/i)
  }
  const rows = new Map<string, TableRow>()
  for (const line of lines.slice(start + 1)) {
    if (!line.trimStart().startsWith('|')) {
      break
    }
    const row = cells(line)
    const id = ROW_ID.exec(row[0] ?? '')?.[0]
    if (id && !rows.has(id)) {
      const cell = (index: number): string => row[index] ?? ''
      rows.set(id, {
        id,
        task: cell(at.task),
        status: cell(at.status),
        check: cell(at.check),
        budget: cell(at.budget)
      })
    }
  }
  return [...rows.values()]
}

export function readWorkBrief(text: string): WorkBrief {
  const lines = text.split('\n')
  const table = tableRows(lines)
  const budgets = table
    .map(({ budget }) => Number.parseFloat(budget.replace(/^[^\d]*/, '').replace(',', '.')))
    .filter((value) => Number.isFinite(value))
  return {
    goal: told(lines, GOAL)[0] ?? null,
    rows: table.map((row) => ({
      id: row.id,
      task: row.task,
      status: row.status,
      done: hqPlanRowDone(row.status),
      check: /`run:\s*((?:\\`|[^`])+)`/.exec(row.check)?.[1]?.replaceAll('\\|', '|') ?? null
    })),
    leavesOut: told(lines, LEAVES_OUT),
    budget: budgets.length > 0 ? budgets.reduce((sum, value) => sum + value, 0) : null,
    stops: told(lines, STOPS)
  }
}

/** What the plan does not say. A work with no row open or closed has no criteria either. */
export function briefGaps(brief: WorkBrief): BriefGap[] {
  const gaps: [BriefGap, boolean][] = [
    ['goal', !brief.goal],
    ['criteria', !brief.rows.some((row) => row.check)],
    ['leavesOut', brief.leavesOut.length === 0],
    ['limit', brief.budget === null],
    ['stops', brief.stops.length === 0]
  ]
  return gaps.filter(([, missing]) => missing).map(([name]) => name)
}
