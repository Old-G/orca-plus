// Custom build (approve-short-list, lead 22.12): text a command only writes into a local file or hands to a
// reader, proven by its steps: each is on a list of what runs no file, or is the project's own tests. Any step
// off the list, or one this cannot read, leaves the text judged as before.
// Why no other script and no ssh (review of #339): a script finds a written file by a glob or an import, and
// a server gets it by `git pull`; no reading of the command shows that.
import { onlyEditsFiles } from './outgoing-python-text'
import { shellSteps, type Step, type StepWord } from './outgoing-shell-steps'

/** `reads`: no step runs a file. `runs`: some run the project's own tests. */
type Level = 'reads' | 'runs'
export type WrittenDoc = { body: string; quoted: boolean }
export type UnrunText = {
  /** The shell text with what `echo`, `printf` and `sed` are given blanked, its length kept. */
  shell: string
  /** Per heredoc: its text runs nowhere here, and is no program for later either. */
  data: boolean[]
  /** Per heredoc: the files it is written to, none of them run here. */
  files: string[][]
  level: Level
}
const READS = new Set(
  '[ : basename break cat cd cksum cmp continue cp cut date df diff dirname du echo exit false file grep egrep fgrep head jq ls md5 mkdir mktemp mv oxfmt oxlint pkill printf pwd rg rm rmdir ruff sed set shasum sleep sort stat tail tee test touch tr true uniq wait wc which'.split(
    ' '
  )
)
const RUNS_PROJECT = new Set('vitest pytest mypy'.split(' '))
const SUBCOMMANDS: Record<string, RegExp> = {
  git: /^(?:add|archive|branch|cat-file|check-ignore|checkout|commit|diff|fetch|log|ls-files|ls-remote|merge-base|push|rev-list|rev-parse|show|status|switch)$/,
  gh: /^(?:pr|issue|run|release)$/,
  glab: /^(?:mr|issue|ci)$/,
  // Why not `terminal`: a shell reads that text.
  orca: /^(?:agent|chat|hq|pulse|worktree)$/
}
const WRAPPER = /^(?:nohup|test-queue|rtk|nice|timeout|xargs)$/
const SHELL = /^(?:ba|z|da)?sh$/
const VITEST = /(?:^|\/)node_modules\/vitest\/vitest\.mjs$/
const PYTHON = /^python[\d.]*$/
// Why: a program found through one of these, or a hook, is another program than the one named.
const STEERS_PROGRAMS = /PATH|ENV|OPTIONS|OPTS|PRELOAD|SHELL|PAGER|EDITOR|^GIT_|^IFS|^PYTHON/
const TOOL_FOLDER = /^(?:\/usr)?\/bin\/|(?:^|\/)(?:node_modules\/\.bin|\.venv\/bin)\//
const HOOKS = /\.husky|hooks\//
const RUNS_HOOKS = /\bgit\s[^\n;|&]*\b(?:commit|push|checkout|switch)\b/
const SHELL_SCRIPT = /\.(?:sh|bash|zsh|command|tool)\b/
const TEXT_FILE =
  /\.(?:md|mdx|txt|log|csv|tsv|jsonl?|ya?ml|toml|html|css|sql|diff|patch|example)$|(?:^|\/)Dockerfile[\w.]*$/
const nameOf = (path: string): string => path.split('/').at(-1) ?? path
const count = (text: string, part: string): number => text.split(part).length - 1

/** The program of a step, past `timeout 60`, `nice -n 19`, `xargs`; null when it cannot be told. */
function programOf(step: Step): StepWord[] | null {
  let words = step.words
  while (words[0] && WRAPPER.test(words[0].text)) {
    const at = words.findIndex(
      ({ text }, i) => i > 0 && !/^(?:-.*|\d+[smh]?|proxy|bypass)$/.test(text)
    )
    if (at === -1) {
      return null
    }
    words = words.slice(at)
  }
  const [head] = words
  return !head || !head.plain || (head.text.includes('/') && !TOOL_FOLDER.test(head.text))
    ? null
    : words
}

class Judge {
  runs = false
  readonly inert = new Set<number>()

  constructor(
    private readonly steps: Step[],
    private readonly docs: WrittenDoc[],
    private readonly command: string
  ) {}

  /** Files each heredoc is written to by its own `cat` or `tee`; empty for one a program reads. */
  filesOf(doc: number): string[] {
    const step = this.steps.find(({ docs }) => docs.includes(doc))
    const args = step?.words[0]?.text === 'tee' ? step.words.slice(1) : []
    return [...(step?.writes ?? []), ...args].map(({ text }) => this.shown(text))
  }

  /** `$B` alone, set here to `$(mktemp -d)/body.md`, is named by what it was set to. */
  shown(path: string): string {
    const name = /^\$\{?(\w+)\}?$/.exec(path)?.[1]
    const values = name
      ? this.steps.flatMap(({ sets }) => sets.filter(({ text }) => text.startsWith(`${name}=`)))
      : []
    return values.length === 1 ? values[0].text : path
  }

  known(step: Step): boolean {
    if (step.sets.some(({ text }) => STEERS_PROGRAMS.test(text.split('=')[0]))) {
      return false
    }
    if (step.words.length === 0) {
      return true
    }
    if (step.words[0].text === 'for') {
      return true
    }
    const words = programOf(step)
    if (!words) {
      return false
    }
    const name = nameOf(words[0].text).replace(/^orca-plus$/, 'orca')
    const args = words.slice(1)
    if (READS.has(name)) {
      // Why: `set -a` hands every name on to a script, a written file's too.
      return name !== 'set' || !args.some(({ text }) => /^-\w*a|allexport/.test(text))
    }
    if (RUNS_PROJECT.has(name)) {
      this.runs = true
      return true
    }
    if (Object.hasOwn(SUBCOMMANDS, name)) {
      const sub = name === 'git' && args[0]?.text === '-C' ? args[2] : args[0]
      return !!sub?.plain && SUBCOMMANDS[name].test(sub.text)
    }
    if (name === 'find') {
      return !args.some(({ text }) => /^-(?:exec|ok)/.test(text))
    }
    if (PYTHON.test(name)) {
      return this.python(step, args)
    }
    if (name === 'node') {
      const tests = VITEST.test(args[0]?.text ?? '')
      this.runs ||= tests
      return tests || args[0]?.text === '--check'
    }
    return SHELL.test(name) && args[0]?.text === '-n'
  }

  private python(step: Step, all: StepWord[]): boolean {
    const args = all.slice(all.findIndex(({ text }) => !/^-[IuBEs]+$/.test(text)))
    const [first, second] = all.length === 0 ? [] : args
    if (first?.text === '-m') {
      this.runs ||= /^(?:pytest|unittest|mypy)$/.test(second?.text ?? '')
      return /^(?:pytest|unittest|mypy|ruff|py_compile|json\.tool)$/.test(second?.text ?? '')
    }
    if (first?.text === '-c') {
      return second?.plain === true && onlyEditsFiles(second.text)
    }
    if (!first || first.text === '-' || /^-[IuBEs]+$/.test(first.text)) {
      return step.docs.length === 1 && this.edits(step.docs[0], step)
    }
    const doc = this.docs.findIndex(
      (_doc, at) => this.filesOf(at).length === 1 && this.filesOf(at)[0] === first.text
    )
    const writer = this.steps.findIndex(({ docs }) => docs.includes(doc))
    return (
      doc !== -1 &&
      count(this.command, nameOf(first.text)) === 2 &&
      // Why: after a `cd` the same name is another file.
      !this.steps.slice(writer).some(({ words }) => words[0]?.text === 'cd') &&
      this.edits(doc, step)
    )
  }

  /** Why no shell script: what such an edit writes into one is run by a later call. */
  private edits(doc: number, step: Step): boolean {
    const { body, quoted } = this.docs[doc]
    const edits =
      quoted && onlyEditsFiles(body) && !step.words.some(({ text }) => SHELL_SCRIPT.test(text))
    if (edits) {
      this.inert.add(doc)
    }
    return edits
  }
}

export function unrunText(shell: string, docs: WrittenDoc[], command: string): UnrunText | null {
  const steps = shellSteps(shell)
  if (!steps || steps.reduce((sum, step) => sum + step.docs.length, 0) !== docs.length) {
    return null
  }
  const judge = new Judge(steps, docs, command)
  // Why the whole command: a copy, a `tee` or a group's own `>` turns the text into a script as well.
  const makesScript = steps.some(
    ({ words, writes }) =>
      writes.some(({ text }) => SHELL_SCRIPT.test(judge.shown(text))) ||
      (/^(?:cp|mv|tee)$/.test(words[0]?.text ?? '') &&
        words.some(({ text }) => SHELL_SCRIPT.test(judge.shown(text))))
  )
  if (
    makesScript ||
    (HOOKS.test(command) && RUNS_HOOKS.test(shell)) ||
    !steps.every((step) => judge.known(step))
  ) {
    return null
  }
  const data = docs.map((_doc, at) => {
    const files = judge.filesOf(at)
    const step = steps.find((one) => one.docs.includes(at))
    return (
      judge.inert.has(at) ||
      (files.length > 0
        ? files.every((file) => TEXT_FILE.test(file))
        : !PYTHON.test(nameOf(step?.words[0]?.text ?? '')))
    )
  })
  const level = judge.runs ? 'runs' : 'reads'
  // Why not next to tests: what `sed` puts into one is run.
  const spans = (level === 'reads' ? steps : [])
    .filter(
      ({ words, writes }) =>
        /^(?:echo|printf|sed)$/.test(words[0]?.text ?? '') &&
        ![...words, ...writes].some(({ text }) => SHELL_SCRIPT.test(text)) &&
        writes.every(({ text }) => TEXT_FILE.test(judge.shown(text)))
    )
    .flatMap(({ words }) => words.slice(1).filter(({ plain }) => plain))
  let blanked = ''
  let from = 0
  for (const { at, end } of spans.sort((a, b) => a.at - b.at)) {
    blanked += shell.slice(from, at) + shell.slice(at, end).replace(/[^\n]/g, ' ')
    from = end
  }
  const files = docs.map((_doc, at) => judge.filesOf(at))
  return { shell: blanked + shell.slice(from), data, files, level }
}
