// A meeting summary posted without an @mention still asks the owner when its task list names them.

const SIGN_LINES = 5
const SUMMARY =
  /^(?:краткие |quick )?(?:итоги|резюме|саммари|протокол|summary|recap|minutes|action items|meeting (?:summary|notes|recap|minutes))(?!\p{L})|[:—–-]\s*(?:итоги|summary|recap|notes)$/iu
/** «Задачи Боба» is not one: that section is about Bob's tasks, not a list by person. */
const TASKS =
  /^(?:задачи(?: (?:на|по|до|и) .{1,40})?|следующие шаги|кто что делает|action items|tasks|to-?dos?|next steps)\s*:?$/iu
const BULLET = /^\s*(?:[•◦▪‣·*-]|\d+[.)])\s+/u
const ASSIGNEES = /^(.{1,120}?)(?:\s*[—–]|\s+-\s|:)/u
const BETWEEN = /\s*[,/+&]\s*|\s+(?:и|and)\s+/iu
const PERSON = /^(?:\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*)?|я|мы|i|me|we|<@[^>]+>)$/u

function bare(line: string): string {
  return line
    .replace(BULLET, '')
    .replace(/[*_~`]|:[a-z0-9_+-]+:|\p{Extended_Pictographic}\uFE0F?/giu, '')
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
  const head = ASSIGNEES.exec(bare(line).replace(/\([^()]{0,200}\)/gu, ''))?.[1]
  return head?.split(BETWEEN).map((name) => name.trim()) ?? null
}

function isHeading(line: string, bulleted: boolean): boolean {
  const text = bare(line)
  if (BULLET.test(line) || /^\s/u.test(line)) {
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
  const start = lines.findIndex((line) => TASKS.test(bare(line)))
  const found: string[] = []
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (found.length && isHeading(line, BULLET.test(found[0]))) {
      break
    }
    if (assignees(line)) {
      found.push(line)
    }
  }
  return found
}

const TASKS_KEPT = 12
const TASK_MAX = 300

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
    .slice(0, TASKS_KEPT)
    .map((line) => bare(line).slice(0, TASK_MAX))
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
