// Custom build (GC1): the text a command only writes to a file, a commit or a chat runs nowhere, whatever
// commands it quotes. Decided for each heredoc apart: where its text goes, and whether a later step may run
// it. The lists name what is known to run nothing; any step off them keeps the text.
import { withoutMessageText } from './outgoing-file-text'
import { isInertPython } from './outgoing-inert-python'
import { RUNS_BY_ITSELF } from './outgoing-inert-text'
import {
  shellOutline,
  withoutBodies,
  type Heredoc,
  type ShellOutline,
  type ShellStep
} from './outgoing-shell-outline'

/** Whether a script's text may do on its own what a rule asks about. */
export type ScriptJudge = (body: string, isPython: boolean) => boolean

const CODE_FILE = /\.(?:py|[cm]?[jt]sx?)$/
const PYTHON = /^(?:[\w./~${}-]*\/)?python[\d.]*$/
const NODE = /^(?:[\w./~-]*\/)?(?:node|bun|tsx|deno)$/
const RUNS_LOCAL_CODE =
  /^(?:npx|npm|pnpm|yarn|vitest|jest|pytest|uv|uvx|\S*\/(?:python[\d.]*|vitest|tsx|pytest|node|bun)|(?:python[\d.]*|node|bun|tsx|deno))$/
const NAMES_A_RUNNER =
  /(?<![\w.-])(?:ssh|sftp|scp|rsync|(?:ba|z|da|k|fi)?sh|source|eval|exec|xargs|psql|mysql|mariadb|sqlite3|mongosh?|redis-cli|docker|podman|nerdctl|kubectl|osascript)(?![\w.-])/
// Why the short way (review 22.12): with none of these words anywhere, nothing here hands a text to a shell.
const MAY_RUN_TEXT =
  /(?<![\w-])(?:ssh|sftp|scp|rsync|(?:ba|z|da|k|fi)?sh|source|eval|psql|mysql|mariadb|sqlite3|mongosh?|redis-cli|clickhouse|cqlsh|sqlcmd|docker|podman|nerdctl|kubectl|ansible|chmod|base64)(?!\w)|(?:^|[\s;&|(])\.\s/
// Why only these: ruby, perl, bun or osascript given a heredoc run it as well.
const WRITES_OR_READS_IT =
  /(?:^|[\s;&|(/])(?:cat|tee|read|git|gh|glab|orca(?:-plus)?|python[\d.]*|node)\s[^\n;|&]*$/
const VIEWS = new Set(
  '[ [[ basename cat cd cmp column comm cut date diff dirname du echo egrep export false fgrep file grep head jq ls mkdir mktemp nl od paste pgrep popd printf ps pushd pwd rg rm rmdir seq set shasum sleep sort stat tail test touch tr true type uniq wait wc which'.split(
    ' '
  )
)
const CHECKS =
  /^(?:\S*\/)?(?:oxlint|oxfmt|eslint|prettier|ruff|black|mypy|shellcheck|tsc) |^(?:ba|z)?sh -n |^\S*node --check |^\S*python[\d.]* -m (?:py_compile|json\.tool|ast) |^(?:gh|glab) (?:api|run|ci) /
// Why not every sed and awk: `s/a/b/e` and `system(…)` run what they are given, `w` writes it.
const EDITS =
  /^sed (?!.*(?:[/#|,][gIp\d]*[ew](?=[\s;'"}]|$)|\d+[ew]\s|--file|-\w*f ))|^awk (?!.*(?:system|getline|\||>|-f ))/
const GIT_RECORDS =
  /^git (?:-C \S+ )?(?:add|blame|branch|checkout|commit|diff|fetch|grep|log|merge-base|mv|push|restore|rev-parse|rm|show|stash|status|tag|worktree) /
const RECORDS =
  /^(?:git (?:-C \S+ )?(?:commit|tag|notes)|gh (?:pr|issue|release)|glab (?:mr|issue|release)|(?:\S*\/)?orca(?:-plus)? (?:chat|agent|hq|pulse|worktree)) /
const KEYWORD =
  /^(?:(?:if|then|elif|else|while|until|do|!|time|\{)\s+|(?:command|builtin|nohup|env(?:\s+-u\s+\w+)*|lockf(?:\s+-t\s+\d+)?\s+\S+|sudo -u \S+|rtk(?: (?:bypass|proxy))?|test-queue|g?timeout(?:\s+-\S+(?:\s+\d+)?)*\s+[\d.]+[smh]?|nice(?:\s+-n\s*\d+)?)\s+|[A-Za-z_]\w*=(?:"[^"\x60(]*"|'[^']*'|[^\s'"\x60(]*)\s+(?=\S))/
const CLOSES_GROUP = /^\s*(?:\}|done|fi|esac)(?=[\s;]|$)/
const QUIET = /(?:\d?>&\d|\d?>&-|&>>?\s*\/dev\/null|\d?>>?\s*\/dev\/null|<\s*\/dev\/null)/g
const WRITES = /(?<![<>&\d=-])1?>>?\|?\s*("[^"\n]+"|'[^'\n]+'|[^\s;&|<>()"']+)/
// What runs, defined again: `cat() { sh; }`, `alias tail=sh`, `exec > >(ssh h sh)`.
const DEFINES = /(?<![\w-])(?:alias\s+|function\s+)([\w-]+)|(?<![\w$.-])([\w-]+)\s*\(\)/g
const MOVES_OUTPUT = /(?<![\w-])exec\s+(?:\{\w+\})?\d*[<>]|>\(/
// `test -f a.sh && bash $_`: the last word of the step before.
const LAST_WORD = /\$(?:_(?!\w)|\{_\W)/
const TRUSTED =
  /^(?:tee|git|gh|glab|orca(?:-plus)?|python[\d.]*|node|bun|tsx|deno|trap|bash|zsh|sh)$/
// A setting by which git, a pager or a shell runs what it names.
const NAMES_A_PROGRAM = /(?:^|\s)(?:GIT_\w+|\w*PAGER|\w*EDITOR|BASH_ENV|ENV|LESSOPEN|PATH)=/
const STARTS_BY_ITSELF = /LaunchAgents|LaunchDaemons|\.git\/hooks|\.husky/
const RUNS_INSIDE = /(?<!\\)(?:\$\(|\x60)/
const TIME_STAMP = /\$\(date\b[^()\n\x60]*\)/g

type Pipe = {
  /** The steps of the pipe, their words with one space between and no heredoc bodies. */
  parts: string[]
  docs: Heredoc[]
}

const unquoted = (text: string): string => text.replace(/["']/g, '')
const baseOf = (path: string): string => path.split('/').at(-1) ?? path

/** The text without what its quotes hold; a quote with a `$(…)` in it stays. */
const withoutQuotes = (text: string): string =>
  text.replace(/'[^']*'|"(?:[^"\\$\x60]|\\[\s\S]|\$(?!\())*"/g, (all) =>
    /^.\S*$/.test(all) && !/[<>()|&;]/.test(all) ? all : '"x"'
  )

const redefines = (shell: string): boolean =>
  [...shell.matchAll(DEFINES)].some(
    ([, alias, name]) => TRUSTED.test(alias ?? name) || VIEWS.has(alias ?? name)
  )

function headOf(part: string): string {
  let text = part
  for (;;) {
    const next = text.replace(KEYWORD, '')
    if (next === text) {
      return text
    }
    text = next
  }
}

/** The step only shows, checks or keeps text; what it reads, it runs nowhere. */
function runsNothing(part: string): boolean {
  let text = withoutQuotes(part).replace(QUIET, ' ')
  // `echo "$(wc -l < x)"`: the inner call is judged by the same list, the innermost first.
  for (;;) {
    const inner = /\$\(([^()\x60]*)\)/.exec(text)
    if (!inner) {
      break
    }
    if (!inner[1].split(/&&|\|\||[;|\n]/).every((step) => runsNothing(step.trim()))) {
      return false
    }
    text = text.replace(inner[0], () => 'x')
  }
  if (/[\x60]|\$\(|<\(/.test(text) || WRITES.test(text) || NAMES_A_PROGRAM.test(text)) {
    return false
  }
  const head = `${headOf(text)} `
  return (
    /^\s*$/.test(head) ||
    VIEWS.has(head.slice(0, head.indexOf(' '))) ||
    CHECKS.test(head) ||
    GIT_RECORDS.test(head) ||
    RECORDS.test(head) ||
    EDITS.test(`${headOf(part)} `) ||
    isInertCall(part) ||
    /^trap (['"])rm -r?f [^;&|\x60]*\1 /.test(`${headOf(part)} `)
  )
}

/** `… | python3 -c "…"` whose code only reads and prints. */
function isInertCall(part: string): boolean {
  const code =
    /^(?:\S*\/)?python3? (?:-[IBusSE]+ )*-c (?:'([^']*)'|"([^"$\x60\\]*)")[^<>$\x60'"]*$/.exec(
      headOf(part.replace(QUIET, ' ')).trim()
    )
  const text = code?.[1] ?? code?.[2]
  return text !== undefined && isInertPython(text) && !/\b(?:open|connect|write_\w+)\b/.test(text)
}

const runsLocalCode = (part: string): boolean =>
  RUNS_LOCAL_CODE.test(headOf(part).split(' ', 1)[0]) && !NAMES_A_RUNNER.test(headOf(part))

const PIPED = /^\|&?$/
const OPENS_GROUP = /^(?:\{|if|while|until|for|case|select)(?=\s|$)/

/** The steps without the empty lines and comments a pipe goes on past. */
function withoutPipeBreaks(text: string, steps: ShellStep[]): ShellStep[] {
  const kept: ShellStep[] = []
  for (const step of steps) {
    const isBreak = step.after === '\n' && /^\s*(?:#.*)?$/.test(text.slice(step.from, step.to))
    if (!isBreak || !PIPED.test(kept.at(-1)?.after ?? '')) {
      kept.push(step)
    }
  }
  return kept
}

/** What reads a pipe. Why `eval`: any step of a group may read it, and only the first one is seen here. */
const readerOf = (part: string, after: string): string =>
  after === '(' || OPENS_GROUP.test(part) ? `eval ${part}` : part

function pipesOf(text: string, outline: ShellOutline): Pipe[] | null {
  const { docs } = outline
  const steps = withoutPipeBreaks(text, outline.steps)
  const pipes: Pipe[] = []
  let isPiped = false
  for (const [index, step] of steps.entries()) {
    const own = docs.filter((doc) => doc.at >= step.from && doc.at < step.to)
    // A body inside the step's `$(…)` is cut; one the step itself opens stands past its end.
    const inner = own.filter((doc) => doc.inside !== null)
    const part = withoutBodies(
      text.slice(step.from, step.to),
      inner.map((doc) => ({ ...doc, from: doc.from - step.from, end: doc.end - step.from }))
    )
      .replace(/\\\r?\n|\s+/g, ' ')
      .trim()
      .replace(/^#.*/, '')
    const closed = CLOSES_GROUP.exec(part)
    const closesGroup = closed !== null || steps[index - 1]?.after === ')'
    const rest = part.slice(closed?.[0].length ?? 0).replace(QUIET, '')
    if (closesGroup && (/>/.test(rest) || (step.after.startsWith('|') && step.after !== '||'))) {
      // What a group prints goes on: only viewers may read it.
      const tail = steps.slice(index + 1)
      const stop = tail.findIndex(({ after }) => !PIPED.test(after))
      const readers = tail.slice(0, stop + 1)
      if (
        />/.test(rest) ||
        !readers.every(({ from, to, after }) =>
          runsNothing(readerOf(text.slice(from, to).trim(), after))
        )
      ) {
        return null
      }
    }
    if (isPiped) {
      const last = pipes.at(-1)
      last?.parts.push(readerOf(part, step.after))
      last?.docs.push(...own)
    } else {
      pipes.push({ parts: [part], docs: own })
    }
    isPiped = PIPED.test(step.after)
  }
  return pipes.filter(({ parts }) => parts.some(Boolean))
}

type Written = {
  doc: Heredoc
  body: string
  pipe: Pipe
  /** Where the text may be found again: files, by their paths, and `$X` of this shell. */
  targets: string[]
  /** `python3 -` runs the body here; what it writes is not known. */
  runner: 'python' | 'node' | null
}

function targetOf(typed: string): string | null {
  const path = unquoted(typed)
  const whole = /^\$\{?(\w+)\}?$/.exec(path)?.[1] ?? null
  const name = baseOf(path)
  // `prof-$n.ts`: a name made up in part needs an ending of its own, or its kind is not known.
  const isKnown = whole
    ? !/^\d+$/.test(whole)
    : name !== '' &&
      !/[*?[\x60(]/.test(name) &&
      (!name.includes('$') || /\w\.\w+$/.test(name) || /\}\.\w+$/.test(name))
  return isKnown && !path.startsWith('/dev/') ? path : null
}

/** This shell runs something inside the body while it writes it. */
const expands = (text: string, { quoted, from, to }: Heredoc): boolean =>
  !quoted && RUNS_INSIDE.test(text.slice(from, to).replace(TIME_STAMP, ''))

/** Where the text goes when the step that opens it is one of the known few; null keeps it. */
function writtenBy(text: string, doc: Heredoc, pipe: Pipe): Written | null {
  const body = text.slice(doc.from, doc.to)
  if (expands(text, doc)) {
    return null
  }
  const written = { doc, body, pipe, targets: [], runner: null }
  const index = pipe.parts.findIndex((part) => part.includes('<<'))
  const part = pipe.parts[index]
  if (index !== 0 || (part.match(/<<(?!<)/g) ?? []).length !== 1) {
    return null
  }
  const head = headOf(part)
  const isShown = pipe.parts.slice(1).every(runsNothing)
  if (doc.inside !== null) {
    const opens = text.slice(doc.inside + 1, doc.at)
    if (!/^\s*cat\s*$/.test(opens) || !/^\s*$/.test(text.slice(doc.end, doc.closes))) {
      return null
    }
    const set = /^(?:export )?([A-Za-z_]\w*)="?\$\(\s*cat <<\S+ ?\)"?$/.exec(head)?.[1]
    if (set) {
      return { ...written, targets: [`$${set}`] }
    }
    const isOnly = (head.match(/\$\(|\x60/g) ?? []).length === 1
    return RECORDS.test(head) && isOnly && isShown ? written : null
  }
  const plain = head.replace(/<<-? ?(?:'[^']*'|"[^"]*"|\\?[\w.-]+)/, ' ').replace(QUIET, ' ')
  const out = WRITES.exec(plain)
  const target = out ? targetOf(out[1]) : null
  const call = (out ? plain.replace(out[0], ' ') : plain).replace(/ +/g, ' ').trim()
  if (
    (out && !target) ||
    WRITES.test(out ? plain.replace(out[0], ' ') : '') ||
    !isShown ||
    /[<\x60]|\$\(/.test(call)
  ) {
    return null
  }
  const targets = target ? [target] : []
  if (call === 'cat') {
    return { ...written, targets }
  }
  const tee = /^tee (?:-a )?("[^"]+"|'[^']+'|\S+)$/.exec(call)
  if (tee) {
    const file = targetOf(tee[1])
    return file ? { ...written, targets: [...targets, file] } : null
  }
  const read = /^(?:IFS= ?)?read (?:-r |-d '' |-d "" |-rd '' )+(\w+)$/.exec(call)
  if (read) {
    return { ...written, targets: [`$${read[1]}`] }
  }
  if (RECORDS.test(`${call} `)) {
    return { ...written, targets }
  }
  const [name, ...rest] = call.split(' ')
  const runner = PYTHON.test(name) ? 'python' : NODE.test(name) ? 'node' : null
  const first = rest.findIndex((word) => !/^-[IBusSE]+$/.test(word))
  return runner && (first === -1 || rest[first] === '-') ? { ...written, targets, runner } : null
}

/** The command without every heredoc body that nothing here can run; `mayAct` keeps a script that acts itself. */
export function withoutWrittenText(
  command: string,
  cwd: string | null,
  mayAct: ScriptJudge
): string {
  const outline = command.includes('<<') ? shellOutline(command) : null
  if (!outline || outline.docs.length === 0) {
    return command
  }
  const shell = withoutBodies(command, outline.docs)
  const without = (docs: Heredoc[]): string =>
    // The closing word stays: without it the rest of the command reads as the body.
    withoutBodies(
      command,
      docs.map((doc) => ({ ...doc, end: doc.to - 1 })).toSorted((a, b) => a.from - b.from)
    )
  if (!MAY_RUN_TEXT.test(withoutMessageText(shell))) {
    return without(
      outline.docs.filter((doc) => {
        const line = command.slice(command.lastIndexOf('\n', doc.at) + 1, doc.at)
        return (
          WRITES_OR_READS_IT.test(line) &&
          !STARTS_BY_ITSELF.test(line) &&
          !expands(command, doc) &&
          !mayAct(command.slice(doc.from, doc.to), /python/.test(line))
        )
      })
    )
  }
  const bare = withoutQuotes(shell)
  const pipes =
    redefines(bare) || MOVES_OUTPUT.test(bare) || LAST_WORD.test(shell)
      ? null
      : pipesOf(command, outline)
  if (!pipes) {
    return command
  }
  const found = pipes.flatMap((pipe) =>
    pipe.docs.flatMap((doc) => writtenBy(command, doc, pipe) ?? [])
  )
  // A step that only writes runs nothing; what a script it holds may do is judged with that script.
  const rest = pipes.filter((pipe) => !found.some((text) => text.pipe === pipe))
  const dropped = found.filter((text) => !mayBeRun(text, rest, shell, cwd, mayAct))
  // Why all or none: a kept script may run another text of this command, by any spelling of its path.
  const isAnyKept = dropped.length < outline.docs.length
  return without(dropped.filter((text) => !isAnyKept || !isFound(text)).map(({ doc }) => doc))
}

/** A later step can find the text: in a file, in a variable, or where a script put it. */
const isFound = ({ targets, runner }: Written): boolean => targets.length > 0 || runner !== null

/** Why no look at names: a shell spells one path in many ways, so a step off the lists may run any written text. */
function mayBeRun(
  written: Written,
  pipes: Pipe[],
  shell: string,
  cwd: string | null,
  mayAct: ScriptJudge
): boolean {
  const { body, targets, runner } = written
  // Of an agent's own folder only the hooks and the settings start anything.
  const placeOf = (path: string): string =>
    (/^[/~$]/.test(path) ? path : `${cwd ?? ''}/${path}`).replace(
      /(?:\.claude|claude-profiles)\/(?!hooks|settings)/g,
      ''
    )
  // `cd .git/hooks` or `F=~/bin/x` may be a part of the path; a program called from a bin folder is not.
  const isWhole = targets.every((path) => /^\/[^$\\]*$/.test(path))
  const around = isWhole
    ? ''
    : placeOf(
        shell
          .replace(/["'\\]/g, '')
          .replace(/(^|[\n;&|(])\s*[^\s=;&|()]*bin\/[\w.-]+(?= )/g, '$1 ')
          .replaceAll('=', ' ')
      )
  if ([...targets.map(placeOf), around].some((place) => RUNS_BY_ITSELF.test(place))) {
    return true
  }
  if (runner && mayAct(body, runner === 'python')) {
    return true
  }
  if (!isFound(written)) {
    return false
  }
  const isCode = targets.length > 0 && targets.every((path) => CODE_FILE.test(path))
  const isHarmless = ({ parts }: Pipe): boolean => {
    const [, , setTo, , over] = SETS.exec(parts[0]) ?? []
    return (
      parts.every(runsNothing) ||
      // `X=$(sh a.sh)` and `for x in $(sh a.sh)` run it as well.
      (parts.length === 1 && runsNothing(`echo ${setTo ?? over ?? '$('}`))
    )
  }
  const others = pipes.filter((other) => !isHarmless(other))
  return others.some(({ parts }) => {
    const isLocalCode = runsLocalCode(parts[0]) && parts.slice(1).every(runsNothing)
    const isWriting = parts.some((part) => withoutOutput(part) !== part)
    if (isLocalCode) {
      // A test runner or a build may load a file that no step names; what it prints another step may run.
      return isCode
        ? mayAct(body, targets[0].endsWith('.py')) || (isWriting && others.length > 1)
        : targets.length > 0
    }
    return true
  })
}

const SETS =
  /^(?:export |local )?([A-Za-z_]\w*)=("[^"\x60]*"|'[^']*'|(?:\$\([^()\x60]*\)|\\.|[^\s\x60;&|])*)$|^for (\w+) in (.*)$/

/** The step without the file its output goes to. */
function withoutOutput(part: string): string {
  const quiet = part.replace(QUIET, ' ')
  const out = WRITES.exec(withoutQuotes(quiet))
  return out && quiet.includes(out[0]) ? quiet.replace(out[0], ' ') : part
}

// Why: a script that starts processes may run the command it quotes, and one that names another
// machine's database may write there.
const RUNS_ON_ITS_OWN =
  /subprocess|os\.(?:system|popen|exec|spawn)|\bpopen\b|child_process|\bexec(?:File)?Sync\b|\bspawn(?:Sync)?\b|paramiko|pexpect|\bfabric\b|(?<!sqlite3\.)\bconnect\(|create_engine|create_pool/i

/** The script may run a command it quotes, or have something else run it. */
export const mayRunCommands: ScriptJudge = (body, isPython) =>
  STARTS_BY_ITSELF.test(body) ||
  (RUNS_ON_ITS_OWN.test(body) &&
    !(isPython && isInertPython(body) && !/\bcreate_(?:engine|pool)\s*\(/.test(body)))

export const mayWriteDatabase: ScriptJudge = (body, isPython) =>
  !isPython || !isInertPython(body) || /\bconnect\b/.test(body)
