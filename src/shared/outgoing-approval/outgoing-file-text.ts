// Custom build (approve-short-list, owner 22.12): the text a command only writes, prints or hands over — a
// test, a note, a commit message, a local script — runs nowhere, whatever commands it quotes. The short
// list of irreversible calls is judged without it; messages and the journal still read all of it.

import { unrunText } from './outgoing-unrun-text'

const OPENER = /(?<!<)<<(?!<)(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))/g

// Why any of these words, wherever it stands (review 22.12): a shell, a server or a database may be what
// runs the text, also from a variable or a file. Patterns that told which one does had holes.
const MAY_RUN_TEXT =
  /(?<![\w-])(?:ssh|sftp|scp|rsync|(?:ba|z|da|k|fi)?sh|source|eval|psql|mysql|mariadb|sqlite3|mongosh?|redis-cli|clickhouse|cqlsh|sqlcmd|docker|podman|nerdctl|kubectl|ansible|chmod|base64)(?!\w)|(?:^|[\s;&|(])\.\s/
// Why: a script that starts processes may run the command it quotes, and one that names another
// machine's database may write there.
const RUNS_ON_ITS_OWN =
  /subprocess|os\.(?:system|popen|exec|spawn)|\bpopen\b|child_process|\bexec(?:File)?Sync\b|\bspawn(?:Sync)?\b|paramiko|pexpect|\bfabric\b|(?<!sqlite3\.)\bconnect\(|create_engine|create_pool/i

// What this shell runs inside an unquoted heredoc; the time on a note is no command to judge.
const RUNS_INSIDE = /(?<!\\)(?:\$\(|\x60)/
const TIME_STAMP = /\$\(date\b[^()\n\x60;|&]*\)/g

// Why only these (review r2, 22.12): ruby, perl, bun or osascript given a heredoc run it as well.
const WRITES_OR_READS_IT =
  /(?:^|[\s;&|(/])(?:cat|tee|read|git|gh|glab|orca(?:-plus)?|python[\d.]*|node)\s[^\n;|&]*$/

/** First line of a heredoc's body, and one past its last. */
type Heredoc = { from: number; to: number; quoted: boolean; readable: boolean; odd: boolean }

/** The command's lines outside heredoc bodies, and where those stand; null when one never ends. */
function splitHeredocs(lines: string[]): { shell: string; docs: Heredoc[] } | null {
  const shell: string[] = []
  const docs: Heredoc[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    shell.push(line)
    for (const opener of line.matchAll(OPENER)) {
      const end = opener[2] ?? opener[3] ?? opener[5]
      const from = i + 1
      let to = from
      while (to < lines.length && (opener[1] ? lines[to].replace(/^\t+/, '') : lines[to]) !== end) {
        to++
      }
      if (to === lines.length) {
        return null
      }
      docs.push({
        from,
        to,
        quoted: opener[5] === undefined || opener[4] !== '',
        // Why: `<<'E'"F"` ends at EF, not at E.
        odd: /^[^\s;|&()<>]/.test(line.slice(opener.index + opener[0].length)),
        readable: WRITES_OR_READS_IT.test(line.slice(0, opener.index))
      })
      i = to
    }
  }
  return { shell: shell.join('\n'), docs }
}

// A message to another chat, a commit or a merge request: its quoted words are read by people and agents.
// What grep looks for runs nowhere either: `grep "docker\|ssh "` is no pipe into ssh.
// Why no `$(` or backquote inside: this shell runs them. Why not `orca terminal`: a shell reads that text.
const TEXT_CALL = String.raw`(?:^|[\n;&|(])[^\S\n]*(?:[\w./~-]{0,200}/)?(?:orca(?:-plus)?\s+(?:chat|agent|hq|pulse|worktree)|git\s+(?:-C\s+\S+\s+)?(?:commit|grep)|[efu]?grep|rg|gh\s+(?:pr|issue|release)|glab\s+(?:mr|issue|release))\s(?:[^\n;|&'"\x60$\\#]|(?<!\s)#|\\[\s\S]|\$(?!\()|'[^']*'|"(?:[^"\\$\x60]|\\[\s\S]|\$(?!\())*")*`
const QUOTED = String.raw`'[^']*'|"(?:[^"\\]|\\[\s\S])*"`
// Why quoted words come first: they are stepped over whole, so a commit inside `ssh h "…"` is no call here.
const TEXT_CALLS = new RegExp(String.raw`${QUOTED}|\\[\s\S]|(${TEXT_CALL})`, 'g')

export function withoutMessageText(command: string): string {
  return command.replace(TEXT_CALLS, (all, call: string | undefined) =>
    call ? call.replace(new RegExp(QUOTED, 'g'), '""') : all
  )
}

/** The command as each kind of rule reads it, without the text it only writes or hands over. */
export type JudgedTexts = {
  /** For what cannot be taken back; anything unsure stays. */
  irreversible: string
  /** For messages, money and the approvals' database: null when every word counts. */
  messages: string | null
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|py)$/
const isCode = (files: string[]): boolean =>
  files.length > 0 && files.every((file) => CODE_FILE.test(file))

export function judgedTexts(command: string): JudgedTexts {
  const lines = command.split('\n')
  const split = splitHeredocs(lines)
  if (!split) {
    return { irreversible: withoutMessageText(command), messages: null }
  }
  const bodies = split.docs.map(({ from, to, quoted }) => ({
    body: lines.slice(from, to).join('\n'),
    quoted
  }))
  const mayRun = MAY_RUN_TEXT.test(withoutMessageText(split.shell))
  const unrun =
    bodies.length > 0 && !split.docs.some(({ odd }) => odd)
      ? unrunText(split.shell, bodies, command)
      : null
  const isText = split.docs.map(
    ({ readable, quoted }, at) =>
      readable && (quoted || !RUNS_INSIDE.test(bodies[at].body.replace(TIME_STAMP, '')))
  )
  const isData = isText.map((text, at) => text && !!unrun?.data[at])
  const harmless = isText.map(
    (text, at) =>
      isData[at] ||
      (text &&
        !RUNS_ON_ITS_OWN.test(bodies[at].body) &&
        (!mayRun || isCode(unrun?.files[at] ?? [])))
  )
  const without = (dropped: boolean[]): string => {
    const shell = (unrun?.shell ?? split.shell).split('\n')
    const kept: string[][] = []
    let line = 0
    split.docs.forEach(({ from, to }, at) => {
      kept.push(shell.splice(0, from - line), lines.slice(dropped[at] ? to : from, to + 1))
      line = to + 1
    })
    return [...kept, shell].flat().join('\n')
  }
  return {
    irreversible: withoutMessageText(without(harmless)),
    messages: unrun ? without(isData) : null
  }
}
