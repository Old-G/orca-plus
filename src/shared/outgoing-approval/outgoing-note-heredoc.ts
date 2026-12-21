// Custom build (auto-approve, owner 22.12): a note an agent appends to a text file with a quoted heredoc
// (`cat >> runs/x.md <<'EOF'`) is data — its words (`ssh`, `rm -rf`, `.env`) run nowhere. 387 cards in 36 h,
// one rejected; dozens were notes held for the text inside them.
// Why only quoted delimiters: an unquoted heredoc expands `$(…)` and backquotes in this shell.
// Why only note extensions: a `.py` or `.sh` written this way is often run next.

// Why a leading variable: `$S/cmd.txt`, `${D}/brief.md` name a scratch folder; the name stays a note.
const NOTE_FILE = String.raw`(?:\$\{?\w+\}?/)?[^\s;&|<>()\x60'"$\\]+\.(?:md|txt|log|csv|tsv|jsonl)`
const DELIMITER = String.raw`(?:'(\w+)'|"(\w+)"|\\(\w+))`
const NOTE_OPENERS = [
  new RegExp(String.raw`(?:^|[;&|({]\s*|\s)cat\s+>>?\s*(${NOTE_FILE})\s+<<(-?)\s*${DELIMITER}\s*$`),
  new RegExp(String.raw`(?:^|[;&|({]\s*|\s)cat\s+<<(-?)\s*${DELIMITER}\s+>>?\s*(${NOTE_FILE})\s*$`),
  new RegExp(
    String.raw`(?:^|[;&|({]\s*|\s)tee\s+(?:-a\s+)?(${NOTE_FILE})\s+<<(-?)\s*${DELIMITER}(?:\s*>\s*/dev/null)?\s*$`
  )
]

const ANY_HEREDOC = /<<(-?)\s*(?:'(\w+)'|"(\w+)"|\\(\w+)|(\w+))/

type Opener = { file: string; strip: boolean; delimiter: string }

function opener(line: string): Opener | null {
  if ((line.match(/<</g) ?? []).length !== 1) {
    return null
  }
  const [catTo, catFrom, tee] = NOTE_OPENERS.map((re) => re.exec(line))
  if (catTo) {
    return { file: catTo[1], strip: catTo[2] === '-', delimiter: catTo[3] ?? catTo[4] ?? catTo[5] }
  }
  if (catFrom) {
    return {
      file: catFrom[5],
      strip: catFrom[1] === '-',
      delimiter: catFrom[2] ?? catFrom[3] ?? catFrom[4]
    }
  }
  if (tee) {
    return { file: tee[1], strip: tee[2] === '-', delimiter: tee[3] ?? tee[4] ?? tee[5] }
  }
  return null
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Why (owner 22.12): elsewhere in the call the note may only be listed, counted, committed or read on
// screen — never fed to a shell, a database, a server or a pipe.
const NOTE_READER =
  /^(?:git\s+(?:add|commit|diff|status|log|show)|wc|ls|head|tail|grep|rg|echo|printf|test|\[|stat|du|open|orca)\b/

const PIPE_RUNNER =
  /^(?:[\w./-]*\/)?(?:(?:ba|da|z|k)?sh|ssh|psql|mysql|mongosh|sqlite3|python[\d.]*|node|perl|ruby|xargs|eval|source|docker|kubectl|curl|tee)\b/

function onlyReadAsNote(lines: string[], from: number, to: number, file: string): boolean {
  const steps = (line: string): string[] => line.split(/&&|\|\||;/)
  // The opener's own step (`cat >> f.md <<'EOF'`) is the last one on its line.
  const rest = [
    ...lines.slice(0, from).flatMap(steps),
    ...steps(lines[from]).slice(0, -1),
    ...lines.slice(to + 1).flatMap(steps)
  ]
  const name = new RegExp(String.raw`(?:^|[^\w./-])${escapeRe(file)}(?![\w.-])`)
  return rest
    .filter((step) => name.test(step))
    .every((step) => {
      // Why: a brief handed to a new chat (`orca agent launch --prompt "$(cat $D/brief.md)"`) stays text.
      const text = step
        .trim()
        .replace(new RegExp(String.raw`^(orca\s.*)"\$\(cat\s+${escapeRe(file)}\)"`), '$1 BRIEF')
      // Why: the note leads its pipeline into a viewer (`… --json 2>&1 | tail -5`), never into a runner.
      const [head, ...piped] = text.split('|')
      return (
        !/[<`]|\$\(/.test(head) &&
        NOTE_READER.test(head) &&
        piped.every((part) => !name.test(part) && !PIPE_RUNNER.test(part.trim()))
      )
    })
}

/** The command with the body of every quoted note heredoc emptied; anything unsure stays as it is. */
export function withoutNoteHeredocs(command: string): string {
  const lines = command.split('\n')
  // Why (Codex r2): bash queues every heredoc opened on one line; with two the bodies are not sure.
  // Why (Codex r3): a backslash-newline joins lines, so openers may queue across them too.
  if (/\\\r?\n/.test(command) || lines.some((line) => (line.match(/<</g) ?? []).length > 1)) {
    return command
  }
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    out.push(line)
    const open = opener(line)
    if (!open) {
      // Why (Codex 22.12): inside any other heredoc a note opener is only text — copy that body untouched.
      const other = ANY_HEREDOC.exec(line)
      if (other) {
        const delimiter = other[2] ?? other[3] ?? other[4] ?? other[5]
        const strip = other[1] === '-'
        for (i++; i < lines.length; i++) {
          out.push(lines[i])
          if ((strip ? lines[i].replace(/^\t+/, '') : lines[i]) === delimiter) {
            break
          }
        }
      }
      continue
    }
    let end = -1
    for (let j = i + 1; j < lines.length; j++) {
      if ((open.strip ? lines[j].replace(/^\t+/, '') : lines[j]) === open.delimiter) {
        end = j
        break
      }
    }
    if (end === -1 || !onlyReadAsNote(lines, i, end, open.file)) {
      continue
    }
    for (let j = i + 1; j < end; j++) {
      out.push('')
    }
    out.push(lines[end])
    i = end
  }
  return out.join('\n')
}
