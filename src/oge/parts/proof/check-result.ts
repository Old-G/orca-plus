export type CheckResult = { passed: boolean; output: string; line: number }

// "Check", "check PASS", "check plan/row", a check script by name. Why not a bare «check»: that is a task status.
const NAMED =
  /(?<![\p{L}\p{N}/_-])(?:Check(?! ?(?:Point|column))|check(?= PASS| (?:\u0438\u0437 )?(?:\u043f\u043b\u0430\u043d\u0430|\u0441\u0442\u0440\u043e\u043a\u0438))|check[\w/.-]*\.(?:sh|py)|[\u041f\u043f]\u0440\u043e\u0432\u0435\u0440\u043a\u0430 (?:\u043f\u043b\u0430\u043d\u0430|\u0441\u0442\u0440\u043e\u043a\u0438)|\u27e8run\u27e9)(?![\p{L}\p{N}_])/gu
// What a program printed or returned. «Green» or «passes» alone is the chat's word, so it is not here.
const PASSED =
  'PASS(?:ED)?|CHECK[-_ =]{0,2}OK|CHECK=0|exit(?: code)? 0|rc ?= ?0|\u043a\u043e\u0434(?:\u043e\u043c)? 0|OK|[1-9]\\d* passed'
const FAILED =
  'RED|FAIL(?:ED)?|CHECK[-_ ]FAIL|exit(?: code)? [1-9]\\d*|rc ?= ?[1-9]\\d*|\u043a\u043e\u0434(?:\u043e\u043c)? [1-9]\\d*|[1-9]\\d* failed|\u043a\u0440\u0430\u0441\u043d\\p{L}*|\u043d\u0435 \u043f\u0440\u043e(?:\u0448[\u0435\u0451]\u043b|\u0448\u043b\u0430|\u0445\u043e\u0434\u0438\u0442)|\u043f\u0430\u0434\u0430\u0435\u0442|\u0443\u043f\u0430\u043b\\p{L}*'
const OUTPUT = new RegExp(
  `(?<![\\p{L}\\p{N}_-])(?:(?<ok>${PASSED})|(?<bad>${FAILED}))(?![\\p{L}\\p{N}_])`,
  'u'
)
// to, if, or else, after, until, waiting, expected, must: said of a result that is not there yet.
const NOT_YET =
  /(?<!\p{L})(?:\u0447\u0442\u043e\u0431\u044b|\u0435\u0441\u043b\u0438|\u043f\u043e\u0441\u043b\u0435|\u043f\u043e\u043a\u0430|\u043a\u043e\u0433\u0434\u0430|\u0436\u0434[\u0443\u0451\u0435]\p{L}*|\u043e\u0436\u0438\u0434\u0430\p{L}*|\u0434\u043e\u043b\u0436\p{L}*|\u043d\u0443\u0436\u043d\u043e|\u0438\u043d\u0430\u0447\u0435|until|if|else|should|must|expect\p{L}*)(?!\p{L})/iu
const OTHER_ROW = /(?<![\p{L}\p{N}])[A-Z]{1,3}\d+[a-z]*(?![\p{L}\p{N}])/u
const ROW_NAMES = new RegExp(OTHER_ROW.source, 'gu')
const REACH = 140
const KEEP = 300

/** Does this line hold the outcome of the row's Check? True, false or, when it only talks about it, null. */
function outcomeOf(line: string, row: string, rows: ReadonlySet<string>): boolean | null {
  const bare = /^[^\p{L}\p{N}]*(PASS|RED) ([A-Za-z0-9]+)(?![\p{L}\p{N}])/u.exec(line)
  if (bare?.[2] === row) {
    return bare[1] === 'PASS'
  }
  // A quoted command must not lend its words: `grep '^PASS' log` is not a result.
  const text = line.replace(/`([^`]*)`/g, (whole, code: string) =>
    OUTPUT.test(code) && code.length < 25
      ? code
      : /check|bash |python|&&|run:/.test(code)
        ? ' \u27e8run\u27e9 '
        : ' '
  )
  let result: boolean | null = null
  for (const named of text.matchAll(NAMED)) {
    const before = text.slice(Math.max(0, named.index - 40), named.index)
    if (
      named[0] === '\u27e8run\u27e9' &&
      !/(?:Check|[\u041f\u043f]\u0440\u043e\u0432\u0435\u0440\u043a\u0430)[^.;]{0,30}$/u.test(
        before
      )
    ) {
      continue
    }
    const from = named.index + named[0].length
    const said = text.slice(from, from + REACH).split(/;|\.\s/)[0]!
    // «A1 is closed (Check PASS)» in the file of A2: the row named last before the word owns the result.
    const sentence = text
      .slice(0, named.index)
      .split(/;|\.\s/)
      .at(-1)!
    const owner = (sentence.match(ROW_NAMES) ?? []).filter((name) => rows.has(name)).at(-1)
    const isNamedAfter = (said.slice(0, 14).match(ROW_NAMES) ?? []).includes(row)
    if (owner !== undefined && owner !== row && !isNamedAfter) {
      continue
    }
    const other = OTHER_ROW.exec(said.slice(0, 14))
    const output = OUTPUT.exec(said)
    if ((other && other[0] !== row) || !output) {
      continue
    }
    if (NOT_YET.test(before.split(/[.;]/).at(-1)!) || NOT_YET.test(said.slice(0, output.index))) {
      continue
    }
    result = output.groups?.ok !== undefined
  }
  return result
}

/** The last recorded outcome of the row's Check in its task file or plan cell. Reads, never runs anything.
 *  `rows`: the ids of the whole plan, to tell a neighbour's result from this row's. */
export function checkResult(
  text: string,
  row: string,
  rows: readonly string[] = []
): CheckResult | null {
  const known = new Set(rows)
  let last: CheckResult | null = null
  for (const [index, line] of text.split('\n').entries()) {
    const passed = outcomeOf(line, row, known)
    if (passed !== null) {
      last = { passed, output: line.trim().slice(0, KEEP), line: index + 1 }
    }
  }
  return last
}
