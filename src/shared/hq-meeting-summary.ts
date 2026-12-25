// A meeting summary posted without an @mention still asks the owner when its task list names them.

const SIGN_LINES = 5
const SUMMARY =
  /^(?:краткие |quick )?(?:итоги|резюме|саммари|протокол|summary|recap|minutes|action items|meeting (?:summary|notes|recap|minutes))(?!\p{L})/iu
/** A report on a period lists what is done, so without a task list it asks nothing. */
const PERIOD =
  /^итоги (?:дня|недели|месяца|квартала|года|спринта)(?!\p{L})|^(?:daily|weekly|monthly|sprint) /iu
const TASKS = /^(?:задачи|action items|tasks|to-?dos?|next steps)\s*:?$/iu
const BULLET = /^\s*(?:[•◦▪‣·*-]|\d+[.)])\s+/u
const ASSIGNEES = /^(.{1,120}?)(?:\s*[—–]|\s+-\s|:)/u
const BETWEEN = /\s*[,/+&]\s*|\s+(?:и|and)\s+/iu
const PERSON = /^(?:\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*)?|я|мы|i|me|we|<@[^>]+>)$/u

function bare(line: string): string {
  return line
    .replace(BULLET, '')
    .replace(/[*_~`]|:[a-z0-9_+-]+:/giu, '')
    .trim()
}

function folded(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/^<@([^|>]+)\|[^>]*>$/u, '<@$1>')
}

/** The people a list line puts before its dash or colon; null when it is not such a line. */
function assignees(line: string): string[] | null {
  const head = ASSIGNEES.exec(bare(line))?.[1]
  const people = head
    ?.replace(/\([^)]*\)/gu, '')
    .split(BETWEEN)
    .map((name) => name.trim())
  return people?.length ? people : null
}

function endsSection(line: string): boolean {
  const text = bare(line)
  return (
    !BULLET.test(line) &&
    !/^\s/u.test(line) &&
    /^[\p{Lu}\d]/u.test(text) &&
    text.length <= 60 &&
    !/[.,;!?]$/u.test(text)
  )
}

/** Lines of the task list; every «Ann — …» line when the summary has no such heading. */
function taskLines(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => TASKS.test(bare(line)))
  if (start === -1) {
    // Why no colon here: without a task list «Ann: …» retells what Ann said.
    return PERIOD.test(bare(lines.find((line) => bare(line)) ?? ''))
      ? []
      : lines.filter((line) => !/^[^—–]*?:/u.test(bare(line).split(/\s-\s/u)[0]))
  }
  const found: string[] = []
  for (const line of lines.slice(start + 1)) {
    const item = assignees(line) !== null
    if (found.length && !item && endsSection(line)) {
      break
    }
    if (item) {
      found.push(line)
    }
  }
  return found
}

/**
 * The owner's own task lines in a meeting summary; empty when the text is not one or gives them none.
 * A name counts only among the assignees («Ann, Bob — …»), never in the task itself.
 */
export function hqOwnerSummaryTasks(text: string, ownerNames: readonly string[]): string[] {
  const names = new Set(ownerNames.map(folded).filter(Boolean))
  const lines = text.split('\n')
  const opening = lines.map(bare).filter(Boolean).slice(0, SIGN_LINES)
  if (!names.size || !opening.some((line) => SUMMARY.test(line))) {
    return []
  }
  return taskLines(lines)
    .filter((line) => {
      const people = assignees(line)
      return (
        people?.some((name) => names.has(folded(name))) &&
        people.every((name) => names.has(folded(name)) || PERSON.test(name))
      )
    })
    .map((line) => line.trim())
}

/** Why first: the task list ends a summary, and a card cuts a long text at its end. */
export function hqSummaryCardText(text: string, tasks: readonly string[]): string {
  const [title = '', ...rest] = text.trim().split('\n')
  return [title, 'Your tasks:', ...tasks, '', 'Full summary:', rest.join('\n').trim()].join('\n')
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
