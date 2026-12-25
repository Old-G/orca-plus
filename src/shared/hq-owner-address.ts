// «Ann, …» at the start of a line calls the owner as an @mention does; her name in prose does not.
import { hqDmCloses } from './hq-dm-noise'
import {
  HQ_BULLET,
  HQ_PERSON,
  hqBareLine,
  hqFoldedName,
  hqSummaryStartAt
} from './hq-meeting-summary'

const GREETING =
  /^(?:привет(?:ик|ствую)?|здравствуй(?:те)?|добр(?:ый|ое|ой|ого) (?:день|дня|утро|утра|вечер|вечера)|хай|hi|hello|hey|good (?:morning|afternoon|evening))(?: (?:всем|коллеги|all|team|everyone))?(?!\p{L})([\s,!]*)/iu
const NAME = /^(?:<@[^>]+>|\p{L}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*)?)(?![\p{L}\p{N}])/u
const AND = /^\s+(?:и|and)\s+|^\s*[/&+]\s*/iu
const COMMA = /^\s*,\s*/u
const DASH = /^\s*[—–:]|^\s+-(?:\s|$)/u
const BEFORE = /^(?:<@[^>]+>\s*)+(?=[^\s,/&+])|^@/u
/** «Ann, who kept the report, …» is about her. */
const ABOUT = /^\s*,\s*(?:котор|who(?:se|m)?(?!\p{L})|which(?!\p{L}))/iu

/** What a line says after it calls one of `names`; null when it does not. */
function saidTo(line: string, names: ReadonlySet<string>): string | null {
  const text = hqBareLine(line)
  if (
    /^\s*>/u.test(line) ||
    (HQ_BULLET.test(line) && /^.{1,120}?(?:[—–]|:(?:\s|$)|\s-\s)/u.test(text))
  ) {
    return null
  }
  const greeting = GREETING.exec(text)
  let rest = text.slice(greeting?.[0].length ?? 0).replace(BEFORE, '')
  // «Hi Ann can you…» calls her; «Hi, Ann fixed it» may not.
  if (greeting && /^\s+$/u.test(greeting[1])) {
    const name = NAME.exec(rest)?.[0]
    if (name && names.has(hqFoldedName(name))) {
      return rest.slice(name.length)
    }
  }
  let said: string | null = null
  let joined = false
  let ended = false
  for (;;) {
    const name = NAME.exec(rest)?.[0]
    const his = !!name && names.has(hqFoldedName(name))
    if (!name || !(his || HQ_PERSON.test(name))) {
      ended = said !== null
      break
    }
    rest = rest.slice(name.length)
    said ??= his ? rest : null
    const and = AND.exec(rest)?.[0]
    const next = and ?? COMMA.exec(rest)?.[0]
    if (!next) {
      break
    }
    joined ||= !!and
    rest = rest.slice(next.length)
  }
  if (said === null || (ABOUT.test(said) && !said.includes('?'))) {
    return null
  }
  // Why: «Ann, Bob — report» is a task list, «Ann, Bob and Carl fixed it» is prose.
  const called = ended || /^\s*[!?]/u.test(rest) || (/^\s*,/u.test(said) && !joined)
  const hello = greeting !== null && /^\s*(?:$|[.:—–-])/u.test(rest)
  return hello || (called && !DASH.test(rest)) ? said : null
}

/** The text calls the owner by name and says more than thanks. From its title on, a summary has its own rule. */
export function hqCallsOwner(text: string, ownerNames: readonly string[]): boolean {
  const names = new Set(ownerNames.map(hqFoldedName).filter(Boolean))
  const lines = text.split('\n')
  const title = hqSummaryStartAt(lines)
  return lines.slice(0, title === -1 ? lines.length : title).some((line, i) => {
    const said = saidTo(line, names)
    return (
      said !== null &&
      !hqDmCloses([said.replace(/^[\s,.!:—–-]+/u, ''), ...lines.slice(i + 1)].join('\n').trim())
    )
  })
}
