// Custom build (approve-short-list, owner 22.12): the text a command only writes, prints or hands over — a
// test, a note, a commit message, a local script — runs nowhere, whatever commands it quotes. The short
// list of irreversible calls is judged without it; messages and the journal still read all of it.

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
const TIME_STAMP = /\$\(date\b[^()\n\x60]*\)/g

// Why only these (review r2, 22.12): ruby, perl, bun or osascript given a heredoc run it as well.
const WRITES_OR_READS_IT =
  /(?:^|[\s;&|(/])(?:cat|tee|read|git|gh|glab|orca(?:-plus)?|python[\d.]*|node)\s[^\n;|&]*$/

/** First line of a heredoc's body, and one past its last. */
type Heredoc = { from: number; to: number; quoted: boolean; readable: boolean }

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
const TEXT_CALL = String.raw`(?:^|[\n;&|(])\s*(?:[\w./~-]{0,200}/)?(?:orca(?:-plus)?\s+(?:chat|agent|hq|pulse|worktree)|git\s+(?:-C\s+\S+\s+)?(?:commit|grep)|[efu]?grep|rg|gh\s+(?:pr|issue|release)|glab\s+(?:mr|issue|release))\s(?:[^\n;|&'"\x60$\\#]|(?<!\s)#|\\[\s\S]|\$(?!\()|'[^']*'|"(?:[^"\\$\x60]|\\[\s\S]|\$(?!\())*")*`
const QUOTED = String.raw`'[^']*'|"(?:[^"\\]|\\[\s\S])*"`
// Why quoted words come first: they are stepped over whole, so a commit inside `ssh h "…"` is no call here.
const TEXT_CALLS = new RegExp(String.raw`${QUOTED}|\\[\s\S]|(${TEXT_CALL})`, 'g')

export function withoutMessageText(command: string): string {
  return command.replace(TEXT_CALLS, (all, call: string | undefined) =>
    call ? call.replace(new RegExp(QUOTED, 'g'), '""') : all
  )
}

/** The command without the text it only writes or hands over; anything unsure stays. */
export function withoutFileText(command: string): string {
  const lines = command.split('\n')
  const split = command.includes('<<') ? splitHeredocs(lines) : null
  if (!split || MAY_RUN_TEXT.test(withoutMessageText(split.shell))) {
    return withoutMessageText(command)
  }
  const dropped = split.docs.filter(({ from, to, quoted, readable }) => {
    const body = lines.slice(from, to).join('\n')
    return (
      readable &&
      (quoted || !RUNS_INSIDE.test(body.replace(TIME_STAMP, ''))) &&
      !RUNS_ON_ITS_OWN.test(body)
    )
  })
  return withoutMessageText(
    lines.filter((_line, at) => !dropped.some(({ from, to }) => at >= from && at < to)).join('\n')
  )
}
