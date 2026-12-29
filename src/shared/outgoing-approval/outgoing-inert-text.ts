// Custom build (OG1): a script that edits files or reads a database names a send in the text it writes and
// can send nothing. Only a command read whole counts: every step, flag and target is on a list here, any
// other shape keeps the card. Answer a finding by a shorter list, never by reading more shell.
import { isInertPython } from './outgoing-inert-python'

type Step = {
  words: string[]
  /** The words with their quotes, as typed. */
  typed: string[]
  writes: { file: string; typed: string; append: boolean }[]
  body: string | null
  /** Every separator since the step before this one. */
  before: string
}

const emptyStep = (before: string): Step => ({
  words: [],
  typed: [],
  writes: [],
  body: null,
  before
})

const WORD_PART =
  /'[^'\n]*'|"(?:[^"\\$\x60\n]|\\[^\n]|\$\w+|\$\{\w+\}|\$(?=["\s|)\\]))*"|\$\w+|\$\{\w+\}|\$\?|[^\s'"\\$\x60;&|<>(){}#!]|(?<=\S)[{}#!]/y
const REDIRECT = /(?:[12]?>&[12]|&>[ \t]*\/dev\/null|2>>?[ \t]*\/dev\/null)(?=[\s;&|]|$)/y
// Why no digit before it: `3<<` is not what the command reads.
const HEREDOC = /(?<!\d)<<[ \t]*(?:'([\w.-]+)'|"([\w.-]+)")(?=[\s;&|]|$)/y
const WRITE = /(?:(?<!\w)1)?(>>?)(?![>&|!(])[ \t]*/y
const NEXT_STEP = /&&|\|\||[;|\n]/y

function wordAt(text: string, from: number): { word: string; end: number } {
  let end = from
  let word = ''
  for (;;) {
    WORD_PART.lastIndex = end
    const part = WORD_PART.exec(text)?.[0]
    if (!part) {
      return { word, end }
    }
    word += part.length > 1 && /['"]/.test(part[0]) ? part.slice(1, -1) : part
    end += part.length
  }
}

/** Every step of the command, a pipe's parts apart; null when any of it is not read for sure. */
function stepsOf(text: string): Step[] | null {
  const steps: Step[] = []
  let step = emptyStep('')
  let waiting: { step: Step; end: string } | null = null
  const at = (pattern: RegExp, index: number): RegExpExecArray | null => {
    pattern.lastIndex = index
    return pattern.exec(text)
  }
  for (let i = 0; i < text.length;) {
    if (text[i] === ' ' || text[i] === '\t') {
      i++
      continue
    }
    const quiet = at(REDIRECT, i)
    const heredoc = quiet ? null : at(HEREDOC, i)
    const write = quiet || heredoc ? null : at(WRITE, i)
    const next = quiet || heredoc || write ? null : at(NEXT_STEP, i)
    if (quiet) {
      i += quiet[0].length
    } else if (heredoc) {
      if (waiting) {
        return null
      }
      waiting = { step, end: heredoc[1] ?? heredoc[2] }
      i += heredoc[0].length
    } else if (write) {
      const from = i + write[0].length
      const { word, end } = wordAt(text, from)
      if (!word) {
        return null
      }
      step.writes.push({ file: word, typed: text.slice(from, end), append: write[1] === '>>' })
      i = end
    } else if (next) {
      const isEmpty = step.words.length + step.writes.length === 0
      steps.push(step)
      step = emptyStep(isEmpty ? step.before + next[0] : next[0])
      i += next[0].length
      if (next[0] === '\n' && waiting) {
        const stop = `\n${text.slice(i)}\n`.indexOf(`\n${waiting.end}\n`)
        if (stop === -1) {
          return null
        }
        waiting.step.body = text.slice(i, i + stop)
        i += stop + waiting.end.length
        waiting = null
      }
    } else {
      const { word, end } = wordAt(text, i)
      if (end === i) {
        return null
      }
      step.words.push(word)
      step.typed.push(text.slice(i, end))
      i = end
    }
  }
  steps.push(step)
  return waiting
    ? null
    : steps.filter(({ words, writes, body }) => words.length + writes.length > 0 || body !== null)
}

// Places whose files something else runs by itself.
const RUNS_BY_ITSELF =
  /(?:^|[/'"\s])(?:\.git|\.githooks|\.husky|\.claude|claude-profiles|LaunchAgents|LaunchDaemons|\.?bin|\.(?:zshrc|zshenv|zprofile|zlogin|bashrc|bash_profile|bash_login|profile|envrc|gitconfig))(?:[/'"\s]|$)|\bcrontabs?\b|\/cron|(?:site|user)customize|\.pth\b/i

const READS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'wc', 'cut', 'echo', 'cd', 'mkdir'])
const SED_PRINTS =
  /^(?:\d+|\$|\/(?:[^/\\\n]|\\.)+\/)(?:,(?:\d+|\$|\/(?:[^/\\\n]|\\.)+\/))?p(?:;(?:\d+|\$)(?:,(?:\d+|\$))?p)*$/
const RG_FLAG =
  /^(?:-[nilcowvFSsNHqU]+|-[ABCgtTmeM]\d*|--(?:files|hidden|count|json|no-heading|heading|line-number|ignore-case|fixed-strings|multiline|files-with-matches|only-matching|glob|type))$/
const GIT_FLAGS: Record<string, RegExp> = {
  // Why no `-O` and `--ext-grep`: each runs a program.
  grep: /^(?:--|-[nilLcwEFGhHoqIe]+|-[ABC]\d+|--(?:line-number|ignore-case|name-only|count|cached))$/,
  status: /^(?:-s|-b|-sb|--short|--porcelain|--branch)$/,
  diff: /^(?:--|-U\d+|--stat|--shortstat|--numstat|--name-only|--name-status|--cached|--staged|--check|--no-color)$/,
  log: /^(?:--|-\d+|-n|-p|--oneline|--stat|--name-only|--no-color|--(?:format|pretty|since|until|author)=.*)$/,
  add: /^(?:--|-A|-u|--all|--update)$/,
  commit: /^(?:-m|-am|-q|-qm|-a|--quiet|--no-edit|--amend|--allow-empty)$/
}

function flagsAre(words: string[], known: RegExp): boolean {
  return words.every((word) => !/^[-$*?[{]/.test(word) || known.test(word))
}

function onlyReadsOrRecords([name, ...rest]: string[]): boolean {
  if (READS.has(name)) {
    return true
  }
  if (name === 'rg') {
    return flagsAre(rest, RG_FLAG)
  }
  if (name === 'sed') {
    return rest[0] === '-n' && SED_PRINTS.test(rest[1] ?? '') && flagsAre(rest.slice(2), /^$/)
  }
  if (name === 'git') {
    const known = Object.hasOwn(GIT_FLAGS, rest[0] ?? '') ? GIT_FLAGS[rest[0]] : null
    return known !== null && flagsAre(rest.slice(1), known)
  }
  return /^(?:(?:\.\/)?node_modules\/\.bin\/)?tsc$/.test(name) && rest.join(' ') === '--noEmit'
}

/** Whether a `python3` step runs its own heredoc: no `-c`, no `-m`, no unknown flag, no file. */
function runsItsHeredoc(words: string[]): boolean {
  return (words.slice(1).find((word) => !/^-[IBusSE]+$/.test(word)) ?? '-') === '-'
}

// Whole, without quotes, variables, `~` or patterns: typed the same, it is the same file.
const LITERAL_PATH = /^\/[\w./-]+\.py$/

/** The text of the file a `python3` step runs, when the step right before surely tried to write it. */
function writtenJustBefore(step: Step, last: Step | undefined): string | null {
  const script = step.typed.slice(1).find((word) => !/^-[IBusSE]+$/.test(word)) ?? ''
  const target = last?.writes[0]
  const isSure =
    LITERAL_PATH.test(script) &&
    target?.typed === script &&
    !target.append &&
    /^[;\n]*$/.test(last?.before ?? '|') &&
    /^(?:[;\n]|&&)+$/.test(step.before)
  return isSure ? (last?.body ?? null) : null
}

const isHarmlessScript = (text: string): boolean =>
  isInertPython(text) && !RUNS_BY_ITSELF.test(text)

/**
 * AP1: the whole command is one `python3` here that runs its own heredoc and reaches only files and a local
 * database: a delete on a server it names is a text it looks for or writes down.
 */
export function isLocalPython(command: string, cwd: string | null): boolean {
  if (!/^\s*python3\s/.test(command) || RUNS_BY_ITSELF.test(cwd ?? '')) {
    return false
  }
  const [step, ...others] = stepsOf(command) ?? []
  return (
    others.length === 0 &&
    step?.words[0] === 'python3' &&
    step.writes.length === 0 &&
    step.body !== null &&
    runsItsHeredoc(step.words) &&
    !step.words.some((word) => RUNS_BY_ITSELF.test(word)) &&
    isHarmlessScript(step.body)
  )
}

/**
 * Whether the command can send nothing: every send it names stands in a Python text that only edits files,
 * and every other step only reads. `command` still has its line breaks and argument lists as typed.
 */
export function onlyEditsFiles(
  command: string,
  cwd: string | null,
  namesSend: (text: string) => boolean
): boolean {
  const steps = stepsOf(command)
  if (!steps || RUNS_BY_ITSELF.test(cwd ?? '')) {
    return false
  }
  let ran = false
  for (const [index, step] of steps.entries()) {
    const { words, writes, body } = step
    const [name] = words
    if (writes.some(({ file }) => RUNS_BY_ITSELF.test(file) || namesSend(file))) {
      return false
    }
    if (name === 'python3') {
      const own = runsItsHeredoc(words) ? body : null
      const text = own ?? (body === null ? writtenJustBefore(step, steps[index - 1]) : null)
      // Why once: a script may rewrite what the next run of python reads.
      if (ran || text === null || !isHarmlessScript(text)) {
        return false
      }
      ran = true
    } else if (body !== null) {
      const [target] = writes
      if (words.join(' ') !== 'cat' || writes.length !== 1) {
        return false
      }
      if (target.file.endsWith('.py') ? !isHarmlessScript(body) : namesSend(body)) {
        return false
      }
    } else {
      const goesWhereItRuns =
        /^(?:cd|mkdir)$/.test(name ?? '') && words.some((word) => RUNS_BY_ITSELF.test(word))
      if (!name || !onlyReadsOrRecords(words) || goesWhereItRuns) {
        return false
      }
    }
    if (namesSend(withoutSearchedText(words))) {
      return false
    }
  }
  return true
}

/** What grep looks for and a commit's text run nowhere. */
function withoutSearchedText(words: string[]): string {
  return /^(?:grep|rg)$/.test(words[0]) ||
    (words[0] === 'git' && /^(?:grep|commit)$/.test(words[1] ?? ''))
    ? ''
    : words.join(' ')
}
