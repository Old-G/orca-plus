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
  /^(?:привет(?:ик|ствую)?|здравствуй(?:те)?|добр(?:ый|ое|ой|ого) (?:день|дня|утро|утра|вечер|вечера)|хай|hi|hello|hey|good (?:morning|afternoon|evening))(,? (?:всем|коллеги|all|team|everyone|guys))?(?!\p{L})([\s,!]*)/iu
const NAME = /^(?:<@[^>]+>|\p{L}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*)?)(?![\p{L}\p{N}])/u
const AND = /^\s+(?:и|and)\s+|^\s*[/&+]\s*/iu
const COMMA = /^\s*,\s*/u
const DASH = /^\s*[—–:]|^\s+-(?:\s|$)/u
const BEFORE = /^(?:<@[^>]+>\s*)+(?![\s,/&+]|(?:и|and)\s)|^@/iu
/** «Ann, who kept the report, …» is about her. */
const ABOUT = /^\s*,\s*(?:котор|who(?:se|m)?(?!\p{L})|which(?!\p{L}))/iu

/** The name a text starts with, without the full stop after it («Ann.», but «Ann S.» as set). */
function nameAt(text: string, names: ReadonlySet<string>): string | undefined {
  const name = NAME.exec(text)?.[0]
  const forms = name ? [name, name.replace(/\.+$/u, ''), name.replace(/\.+(?: .*)?$/u, '')] : []
  return forms.find((form) => names.has(hqFoldedName(form))) ?? name
}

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
  const hailed = text.slice(greeting?.[0].length ?? 0)
  // «Hi Ann can you…» calls her; «Hi, Ann fixed it» and «Hi all Ann fixed it» may not.
  if (greeting && !greeting[1] && /^\s+$/u.test(greeting[2])) {
    const name = nameAt(hailed, names)
    const his = [name, name?.split(' ')[0]].find((one) => one && names.has(hqFoldedName(one)))
    if (his) {
      return hailed.slice(his.length)
    }
  }
  let rest = hailed.replace(BEFORE, '')
  let said: string | null = null
  let joined = false
  let grouped = false
  let ended = false
  for (;;) {
    const name = nameAt(rest, names)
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
    // «Bob and Ann, …»: the comma after «and» ends the people called, and what follows is said to them.
    grouped ||= !and && joined && said !== null
    joined ||= !!and
    rest = rest.slice(next.length)
  }
  if (said === null || (ABOUT.test(said) && !/^[^.!?]*\?/u.test(said))) {
    return null
  }
  // Why: «Ann, Bob — report» is a task list, «Ann, Bob and Carl fixed it» is prose.
  const called = ended || grouped || /^\s*[!?]/u.test(rest) || (/^\s*,/u.test(said) && !joined)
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
