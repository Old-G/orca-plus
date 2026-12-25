// A meeting summary posted without an @mention still asks the owner when its task list names them.

const SIGN_LINES = 5
const SUMMARY =
  /^(?:краткие |quick )?(?:итоги|резюме|саммари|протокол|summary|recap|minutes|action items|meeting (?:summary|notes|recap|minutes))(?!\p{L})|[:—–-]\s*(?:итоги|summary|recap|notes)$/iu
/** «Задачи Боба» is not one: that section is about Bob's tasks, not a list by person. */
const TASKS =
  /^(?:задачи(?: (?:на|по|до|и) .{1,40})?|следующие шаги|кто что делает|action items|tasks|to-?dos?|next steps)\s*:?$/iu
export const HQ_BULLET = /^\s*(?:[•◦▪‣·*-]|\d+[.)])\s+/u
const ASSIGNEES = /^(.{1,120}?)(?:\s*[—–]|\s+-\s|:)/u
const BETWEEN = /\s*[,/+&]\s*|\s+(?:и|and)\s+/iu
export const HQ_PERSON = /^(?:\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*)?|я|мы|i|me|we|<@[^>]+>)$/u

/** For matching only: it drops characters a task may need. */
export function hqBareLine(line: string): string {
  return line
    .replace(HQ_BULLET, '')
    .replace(/[*_~`]|:[a-z0-9_+-]+:|\p{Extended_Pictographic}\uFE0F?/giu, '')
    .trim()
}

// A pair counts only around whole words: customer_prod, *.ts and 2*3*4 are not formatting.
const MARKED = ['*', '_', '~'].map(
  (mark) =>
    new RegExp(
      `(?<![^\\s([{"'«—–*_~]|[${mark}])[${mark}](?=[^\\s${mark}])([^${mark}]*[^\\s${mark}])[${mark}](?![^\\s)\\]}"'»—–.,;:!?*_~]|[${mark}])`,
      'gu'
    )
)

/** A task's own words: only its bullet and Slack's paired formatting go; code keeps what is inside. */
function taskWords(line: string): string {
  return line
    .replace(HQ_BULLET, '')
    .split(/`([^`]+)`/u)
    .map((part, at) =>
      at % 2 ? part : MARKED.reduce((said, mark) => said.replace(mark, '$1'), part)
    )
    .join('')
    .trim()
}

/** The words a card's tasks were read from; a symbol, so a copy of the card keeps it and its row does not. */
const TASKS_FROM = Symbol('ownerTasksFrom')

/** A saved card's tasks, tied to its text as saved. */
export function hqOwnerTasksField(tasks: string[], text: string): { ownerTasks?: string[] } {
  const field = { ownerTasks: tasks, [TASKS_FROM]: text }
  return tasks.length ? field : {}
}

type TasksCard = { text: string; ownerTasks?: string[]; wholeThread?: boolean }

/**
 * The tasks that go with a text: none once the owner edited the words they were read from. A thread is
 * read anew at the send and has the message uncut, so only the tasks it still gives go with it.
 */
export function hqTasksToSend(card: TasksCard): string[] {
  const flat = (words: string): string => words.replace(/\s+/g, ' ').trim()
  const from: unknown = Reflect.get(card, TASKS_FROM)
  if (typeof from === 'string' && !flat(card.text).includes(flat(from))) {
    return []
  }
  const tasks = card.ownerTasks ?? []
  const said = card.wholeThread ? flat(hqBareLine(card.text)) : null
  return said === null ? tasks : tasks.filter((task) => said.includes(flat(hqBareLine(task))))
}

/** All the words a chat gets from the card: a task past the text's cut names tickets too. */
export function hqWordsToSend(card: TasksCard): string {
  return [card.text, ...hqTasksToSend(card)].join('\n')
}

export function hqFoldedName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/^<@([^|>]+)\|[^>]*>$/u, '<@$1>')
}

/** The people a list line puts before its dash or colon; null when it is not such a line. */
function assignees(line: string): string[] | null {
  const head = ASSIGNEES.exec(hqBareLine(line).replace(/\([^()]{0,200}\)/gu, ''))?.[1]
  return head?.split(BETWEEN).map((name) => name.trim()) ?? null
}

function isHeading(line: string, bulleted: boolean): boolean {
  const text = hqBareLine(line)
  if (HQ_BULLET.test(line) || /^\s/u.test(line)) {
    return false
  }
  return (
    // A plain line under a bulleted list starts the next part («Решения: …»).
    (bulleted && /^\p{Lu}/u.test(text)) ||
    /^[^—–:]+:$/u.test(text) ||
    (!assignees(line) && /^[\p{Lu}\d]/u.test(text) && text.length <= 60 && !/[.,;!?]$/u.test(text))
  )
}

/** Why a heading is required: above it a summary retells («Ann: …» is what Ann said). */
function taskLines(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => TASKS.test(hqBareLine(line)))
  const found: string[] = []
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (found.length && isHeading(line, HQ_BULLET.test(found[0]))) {
      break
    }
    if (assignees(line)) {
      found.push(line)
    }
  }
  return found
}

/** The line a meeting summary's title is on; -1 when the text is not one. */
function summaryTitleAt(lines: readonly string[]): number {
  const opening = lines.flatMap((line, at) => (hqBareLine(line) ? [at] : [])).slice(0, SIGN_LINES)
  return opening.find((at) => SUMMARY.test(hqBareLine(lines[at]))) ?? -1
}

/** Where a summary with a task list begins; -1 when there is none («Резюме» may be a CV). */
export function hqSummaryStartAt(lines: readonly string[]): number {
  return lines.some((line) => TASKS.test(hqBareLine(line))) ? summaryTitleAt(lines) : -1
}

const TASKS_KEPT = 12
const TASK_MAX = 300

/**
 * The owner's own task lines in a meeting summary; empty when the text is not one or gives them none.
 * A name counts only among the assignees («Ann, Bob — …»), never in the task itself.
 */
export function hqOwnerSummaryTasks(text: string, ownerNames: readonly string[]): string[] {
  const names = new Set(ownerNames.map(hqFoldedName).filter(Boolean))
  const lines = text.split('\n')
  if (!names.size || summaryTitleAt(lines) === -1) {
    return []
  }
  return taskLines(lines)
    .filter((line) => {
      const people = assignees(line)
      return (
        people?.some((name) => names.has(hqFoldedName(name))) &&
        people.every((name) => names.has(hqFoldedName(name)) || HQ_PERSON.test(name))
      )
    })
    .slice(0, TASKS_KEPT)
    .map((line) => taskWords(line).slice(0, TASK_MAX))
}

/** Every form the owner is named by: the ones they set, and their profile's full and first name. */
export function hqOwnerNameForms(
  set: readonly string[],
  profiles: readonly (string | null | undefined)[]
): string[] {
  const full = profiles.flatMap((name) => (name?.trim() ? [name.trim()] : []))
  const all = [...set, ...full, ...full.map((name) => name.split(/\s+/u)[0])]
  return [...new Set(all.map((name) => name.trim()).filter((name) => name.length > 1))]
}

const NAME_SEARCHES = 3

/** Slack searches that find a message naming the owner: one per different first word. */
export function hqOwnerNameSearches(ownerNames: readonly string[]): string[] {
  const words = new Map<string, string>()
  for (const name of ownerNames) {
    const word = name.trim().split(/\s+/u)[0]
    if (/^\p{L}[\p{L}'’-]+$/u.test(word) && !words.has(word.toLowerCase())) {
      words.set(word.toLowerCase(), word)
    }
  }
  return [...words.values()].slice(0, NAME_SEARCHES)
}
