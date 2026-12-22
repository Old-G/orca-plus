// Custom build (approve-short-list, lead 22.12): text a command only writes into a local file or hands to a
// reader, proven by its steps: each is on a list of what runs no file. Any step off the list, or one this
// cannot read, leaves the text judged as before.
// Why so short a list (review of #339, two rounds): another script, a server, the project's tests, a git hook
// and a pushed CI file each ran the text after all, and no reading of the command shows that.
import { onlyEditsFiles } from './outgoing-python-text'
import { shellSteps, type Step, type StepWord } from './outgoing-shell-steps'

export type WrittenDoc = { body: string; quoted: boolean }
export type UnrunText = {
  /** The shell text with what `echo` and `printf` are given blanked, its length kept. */
  shell: string
  /** Per heredoc: its text runs nowhere here, and is no program for later either. */
  data: boolean[]
  /** Per heredoc: the files it is written to, none of them run here. */
  files: string[][]
}
const READS = new Set(
  '[ : basename break cat cd cksum cmp continue cp cut date df diff dirname du echo exit false file grep egrep fgrep head jq ls md5 mkdir mktemp mv printf pwd rm rmdir set shasum sleep stat tail tee test touch tr true uniq wait wc which'.split(
    ' '
  )
)
// Why no `commit`, `push`, `checkout`: hooks and the CI run what the text says. Why no `fetch`: `--upload-pack`.
const SUBCOMMANDS: Record<string, RegExp> = {
  git: /^(?:add|branch|cat-file|check-ignore|diff|log|ls-files|merge-base|rev-list|rev-parse|show|status) /,
  gh: /^(?:pr|issue) (?:create|edit|view|list|diff|checks|comment)$/,
  glab: /^(?:mr|issue) (?:update|view|list|diff|note)$/,
  // Why not `terminal`: a shell reads that text. Why not `worktree`: a new one runs its setup.
  orca: /^(?:agent|chat|hq|pulse) /
}
// Why no other script: GNU sed's `e` runs what it reads.
const SED_SCRIPT =
  /^(?:(?:[\d$,+;\spdq]|\/[^/\\]*\/)*|s([/#|])(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[gpI\d]*)$/
const SHELL = /^(?:ba|z|da)?sh$/
const PYTHON = /^python[\d.]*$/
// Why: a program found through one of these, or a hook, is another program than the one named.
const STEERS_PROGRAMS = /PATH|ENV|OPTIONS|OPTS|PRELOAD|SHELL|PAGER|EDITOR|^GIT_|^IFS|^PYTHON/
const TOOL_FOLDER = /^(?:\/usr)?\/bin\/|(?:^|\/)\.venv\/bin\//
const SHELL_SCRIPT = /\.(?:sh|bash|zsh|command|tool)\b/
// Why no .json, .yaml, .toml: an agent, a hook or the CI may run what such a file names.
const TEXT_FILE = /\.(?:md|mdx|txt|log|csv|tsv|jsonl|html|css|sql|diff|patch)$/
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py)$/
const nameOf = (path: string): string => path.split('/').at(-1) ?? path
const count = (text: string, part: string): number => text.split(part).length - 1

/** The program of a step; null when it cannot be told. */
function programOf({ words }: Step): StepWord[] | null {
  const [head] = words
  return !head || !head.plain || (head.text.includes('/') && !TOOL_FOLDER.test(head.text))
    ? null
    : words
}

function sedOnlyEdits(args: StepWord[]): boolean {
  const options = args.filter(({ text }) => text.startsWith('-'))
  const script = args.find(({ text }) => text !== '' && !text.startsWith('-'))
  return (
    options.every(({ text }) => /^-(?:n|E|i|i\.\w+|nE|En)$/.test(text)) &&
    !!script?.plain &&
    SED_SCRIPT.test(script.text)
  )
}

class Judge {
  ranPython = false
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
    if (Object.hasOwn(SUBCOMMANDS, name)) {
      const [first, second] = name === 'git' && args[0]?.text === '-C' ? args.slice(2) : args
      return !!first?.plain && SUBCOMMANDS[name].test(`${first.text} ${second?.text ?? ''}`)
    }
    if (name === 'find' || name === 'sort' || name === 'rg') {
      return !args.some(({ text }) => /\$|^-(?:exec|ok|-pre|-comp)/.test(text))
    }
    if (name === 'sed') {
      return sedOnlyEdits(args)
    }
    if (name === 'ruff') {
      return true
    }
    if (PYTHON.test(name)) {
      return this.python(step, args)
    }
    if (name === 'node') {
      return args[0]?.text === '--check'
    }
    return SHELL.test(name) && args[0]?.text === '-n' && args.length === 2
  }

  private python(step: Step, all: StepWord[]): boolean {
    this.ranPython = true
    const args = all.slice(all.findIndex(({ text }) => !/^-[IuBEs]+$/.test(text)))
    const [first, second] = all.length === 0 ? [] : args
    if (first?.text === '-m') {
      return /^(?:ruff|py_compile|json\.tool)$/.test(second?.text ?? '')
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
  const known = steps.every((step) => judge.known(step))
  // Why every target: a copy, a `tee` or a group's own `>` turns the text into a program as well.
  const targets = steps.flatMap(({ words, writes }) => [
    ...writes,
    ...(/^(?:cp|mv|tee)$/.test(nameOf(words[0]?.text ?? ''))
      ? words.slice(1).filter(({ text }) => !text.startsWith('-'))
      : [])
  ])
  const files = docs.map((_doc, at) => judge.filesOf(at))
  const edits = files.filter((_files, at) => judge.inert.has(at)).flat()
  const mayRun = targets
    .map(({ text }) => judge.shown(text))
    .some(
      (file) =>
        !(TEXT_FILE.test(file) || SOURCE_FILE.test(file)) ||
        // Why: python imports a `copy.py` written next to it.
        (judge.ranPython && file.endsWith('.py') && !edits.includes(file))
    )
  if (!known || mayRun) {
    return null
  }
  const data = docs.map((_doc, at) => {
    const step = steps.find((one) => one.docs.includes(at))
    return (
      judge.inert.has(at) ||
      (files[at].length > 0
        ? files[at].every((file) => TEXT_FILE.test(file))
        : !PYTHON.test(nameOf(step?.words[0]?.text ?? '')))
    )
  })
  const spans = steps
    .filter(
      ({ words, writes }) =>
        /^(?:echo|printf)$/.test(words[0]?.text ?? '') &&
        writes.every(({ text }) => TEXT_FILE.test(judge.shown(text)))
    )
    .flatMap(({ words }) => words.slice(1).filter(({ plain }) => plain))
  let blanked = ''
  let from = 0
  for (const { at, end } of spans.sort((a, b) => a.at - b.at)) {
    blanked += shell.slice(from, at) + shell.slice(at, end).replace(/[^\n]/g, ' ')
    from = end
  }
  return { shell: blanked + shell.slice(from), data, files }
}
