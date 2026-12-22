// Custom build (approve-short-list, owner 22.12): the text a command only writes, prints or hands over — a
// test, a note, a commit message, a local script — runs nowhere, whatever commands it quotes. The short
// list of irreversible calls is judged without it; messages and the journal still read all of it.
import { contextKeys } from './outgoing-shell-words'

const OPENER = /(?<!<)<<(?!<)(-?)\s*(?:'(\w+)'|"(\w+)"|\\(\w+)|(\w+))/g
const RUNNER = String.raw`(?:ssh|(?:ba|z|da|k)?sh|psql|mysql|mariadb|mongosh?|sqlite3|redis-cli|docker|kubectl)`
// Why: a body one of these reads is a script or a query.
const READS_AS_CODE = new RegExp(String.raw`(?:^|[^\w.-])${RUNNER}(?![\w.-])`)
const SHELL = String.raw`(?:[\w./~-]*/)?(?:ba|z|da|k)?sh`
// Why: the file just written may be what this runs; which file it is, is not worth reading for.
const RUNS_A_FILE = new RegExp(
  [
    String.raw`(?:^|[\s;&|('"\x60])${SHELL}\s+(?:-(?!c\b)\S+\s+)*(?!-)\S`,
    String.raw`\|&?\s*(?:sudo\s+)?(?:\S*/)?${RUNNER}(?![\w.-])`,
    String.raw`(?:^|[\s;&|(])(?:source|\.)\s+(?!\S*\.env\b)\S`,
    String.raw`(?:^|[\s;&|(])(?:\.{1,2}|~)/\S*\.sh\b`,
    String.raw`\bchmod\s+\S*x`,
    String.raw`(?:^|[^\w.-])${RUNNER}\s[^\n;|]*<(?!<)`,
    String.raw`\bpsql\b[^\n;|&]*\s(?:-f|--file)`,
    // Why any copy: a script sent to a server or into a container is run there next.
    String.raw`(?:^|[^\w.-])(?:scp|rsync|base64|docker\s+cp)\s`,
    String.raw`(?:^|[^\w.-])${RUNNER}\s[^\n;|]*\$\(\s*(?:cat\b|<)`
  ].join('|')
)
// Why: a script that starts processes may run the command it quotes.
const STARTS_PROCESSES =
  /subprocess|os\.(?:system|popen|exec|spawn)|\bpopen\b|child_process|\bexec(?:File)?Sync\b|\bspawn(?:Sync)?\b|paramiko|pexpect|\bfabric\b/i

// What this shell runs inside an unquoted heredoc; the time on a note is no command to judge.
const RUNS_INSIDE = /(?<!\\)(?:\$\(|\x60)/
const TIME_STAMP = /\$\(date\b[^()\n\x60]*\)/g

type Heredoc = {
  /** Lines of the body: first, and one past the last. */
  from: number
  to: number
  /** Where `<<` stands in the shell text, its line and that line's start. */
  at: number
  line: string
  lineAt: number
  quoted: boolean
  body: string
}

/** The shell's own text with every heredoc body dropped, and the bodies; null when one never ends. */
function splitHeredocs(lines: string[]): { shell: string; docs: Heredoc[] } | null {
  let shell = ''
  const docs: Heredoc[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineAt = shell.length
    // Why blanked: contextKeys would look for the end of a body that is no longer there.
    shell += `${line.replace(OPENER, (opener) => ' '.repeat(opener.length))}\n`
    for (const opener of line.matchAll(OPENER)) {
      const end = opener[2] ?? opener[3] ?? opener[4] ?? opener[5]
      const from = i + 1
      let to = from
      while (to < lines.length && (opener[1] ? lines[to].replace(/^\t+/, '') : lines[to]) !== end) {
        to++
      }
      if (to === lines.length) {
        return null
      }
      const at = lineAt + (opener.index ?? 0)
      const body = lines.slice(from, to).join('\n')
      docs.push({ from, to, at, line, lineAt, quoted: opener[5] === undefined, body })
      i = to
    }
  }
  return { shell, docs }
}

/** The step of the line that opens the heredoc, with the pipe after it: what reads the body. */
function readerOf({ line, at, lineAt }: Heredoc): string {
  const column = at - lineAt
  const before =
    line
      .slice(0, column)
      .split(/;|&&|\|\|/)
      .at(-1) ?? ''
  return before + (line.slice(column).split(/;|&&|\|\|/)[0] ?? '')
}

function isFileText(doc: Heredoc, shell: string, keys: string[]): boolean {
  const quote = (keys[doc.at] ?? '').split(',').find((open) => /^['"\x60]/.test(open))
  // Why: inside a quote it belongs to that quote's command (`ssh h 'python3 - <<X`), unless it only
  // prints an argument begun on this line (`git commit -m "$(cat <<'X'`).
  const argument =
    /\$\(\s*cat\s*$/.test(shell.slice(0, doc.at)) &&
    Number(/\d+$/.exec(quote ?? '')?.[0] ?? doc.lineAt) >= doc.lineAt
  return (
    (!quote || argument) &&
    (doc.quoted || !RUNS_INSIDE.test(doc.body.replace(TIME_STAMP, ''))) &&
    // Why: a line joined to its neighbour may name the reader there.
    !/\\\r?\n$/.test(shell.slice(0, doc.lineAt)) &&
    !/\\\r?$/.test(doc.line) &&
    !READS_AS_CODE.test(readerOf(doc)) &&
    !STARTS_PROCESSES.test(doc.body)
  )
}

// A message to another chat, a commit or a merge request: its quoted words are read by people and agents.
// Why no `$(` or backquote inside: this shell runs them. Why not `orca terminal`: a shell reads that text.
const TEXT_CALL =
  /(?:^|[\n;&|(])\s*(?:\S*\/)?(?:orca(?:-plus)?\s+(?:chat|agent|hq|pulse|worktree)|git\s+(?:-C\s+\S+\s+)?commit|gh\s+(?:pr|issue|release)|glab\s+(?:mr|issue|release))\s(?:[^\n;|&'"\x60$]|\$(?!\()|'[^']*'|"(?:[^"\\$\x60]|\\[\s\S]|\$(?!\())*")*/g

function withoutMessageText(command: string): string {
  return command.replace(TEXT_CALL, (call) => call.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, '""'))
}

/** The command without the text it only writes or hands over; anything unsure stays. */
export function withoutFileText(command: string): string {
  return withoutMessageText(withoutHeredocText(command))
}

function withoutHeredocText(command: string): string {
  const lines = command.split('\n')
  const split = command.includes('<<') ? splitHeredocs(lines) : null
  if (!split || split.docs.length === 0 || RUNS_A_FILE.test(split.shell)) {
    return command
  }
  const keys = contextKeys(split.shell)
  const dropped = split.docs.filter((doc) => isFileText(doc, split.shell, keys))
  return lines
    .filter((_line, at) => !dropped.some(({ from, to }) => at >= from && at < to))
    .join('\n')
}
