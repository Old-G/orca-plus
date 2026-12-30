// Custom build (approve-short-list, lead 22.12): a local file whose text runs on a server or in a container —
// `ssh h bash -s < fix.sh`, `cat fix.sh | ssh h sh`, `ssh h "$(cat fix.sh)"`. It is judged as if it were typed
// into the command; what cannot be read is unread, and on a host off the owner's list that keeps a card.
import { isWithin } from './outgoing-own-text'
import { endOfCall, MAX_CALLS, serverPlaces, SSH_CALL } from './outgoing-remote-scope'
import { bindingsIn, contextKeys, keysOf } from './outgoing-shell-words'

/** The text of a file on this machine, or null: no such file, not text, too long, another machine's path. */
export type ScriptReader = (cwd: string | null, path: string) => string | null
let readScript: ScriptReader = () => null

export function setScriptReader(read: ScriptReader): void {
  readScript = read
}

export type FedScripts = {
  /** The command with every fed text it could read in front of it, as a heredoc. */
  text: string
  /** Something runs on a server that nobody has read. */
  unread: boolean
}

const WORD = String.raw`(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|()<>"'\x60])+`
// Why not `<name>` with nothing after it: that is an address or a placeholder in a text.
const STDIN = new RegExp(
  String.raw`(?<![<>])<(?![<(&])(?![^\s<>]*>["'\x60]?(?:\n|$))\s*(${WORD})`,
  'g'
)
const FROM_PROCESS = /(?<![<>])<\s*<\(/g
const SUBSTITUTED = /(?<!\\)(?:\$\(|\x60)\s*(?:cat\s|<)([^()\x60\n;|&]*)/g
const CAT = /(?<![\w./-])cat\s/
const RUNS_ELSEWHERE = /(?<![\w./-])(?:ssh|docker|podman|nerdctl|kubectl)\s/
// Why a lookahead: a match must not swallow the next pipe.
const PIPED_ELSEWHERE =
  /\|(?=[^\S\n]*(?:\w+=[^\s;&]*[^\S\n]+|sudo[^\S\n]+)*(?:ssh|docker|podman|nerdctl|kubectl)[^\S\n])/g
const ASSIGNED = /(?:^|[\s;&|(])(\w+)=["']?$/
const FOLDER_CHANGE = /(?:^|[\n;&|(])\s*(?:cd|pushd)\s+([^\n;&|)]*)/g

/** Every `cat a b |`. Why from the pipe back: from each `cat` on, a long line is read once per `cat`. */
function pipedCats(shell: string): { files: string; index: number }[] {
  const found: { files: string; index: number }[] = []
  let from = 0
  for (const { index: end } of shell.matchAll(/[()\x60\n;|&<>]/g)) {
    const pipe = shell[end] === '|' && shell[end + 1] !== '|'
    const cat = pipe && CAT.exec(shell.slice(Math.max(0, from - 1), end))
    if (cat) {
      const index = Math.max(0, from - 1) + cat.index
      found.push({ files: shell.slice(index + cat[0].length, end), index })
    }
    // A line break right after `cat` is still the space before its files.
    from = /(?<![\w./-])cat\n$/.test(shell.slice(Math.max(0, end - 4), end + 1)) ? end - 3 : end + 1
  }
  return found
}

type Feed = { file: string; at: number; onServer: boolean }

/** The step up to an index, from the separator before it. */
function stepBefore(shell: string, at: number): string {
  let from = at
  while (from > 0 && !/[\n;|&(]/.test(shell[from - 1])) {
    from--
  }
  return shell.slice(from, at)
}

function feedsIn(shell: string): Feed[] {
  const keys = contextKeys(shell)
  const onServer = serverPlaces(shell, keys)
  const inside = serverPlaces(shell, keys, true)
  const opens = (at: number): string[] => (keys[at] ?? '').split(',').filter(Boolean)
  const here = (at: number): boolean => opens(at).every((open) => open.startsWith('('))
  // Why the context of the call: in `ssh h "sh < /srv/x"` the server opens the file, not this machine.
  const sshCalls = [...shell.matchAll(SSH_CALL)]
  if (sshCalls.length > MAX_CALLS) {
    return [{ file: '$', at: 0, onServer: true }]
  }
  const calls = sshCalls.map((call) => {
    const at = call.index + call[0].search(/ssh/)
    return { key: keys[at] ?? '', at, end: endOfCall(shell, keys, at) }
  })
  const inCall = (at: number): boolean =>
    calls.some((call) => call.key === keys[at] && call.at < at && at < call.end)
  // `SSH="ssh h"; $SSH bash -s < fix.sh`: the call is a quoted text, so any step may be it.
  const quotedCall = calls.some(({ at }) => /^['"]/.test(opens(at).at(-1) ?? ''))
  const container = (at: number): boolean => here(at) && inside(at) && !onServer(at)

  const feeds: Feed[] = []
  const add = (files: string, at: number, server: boolean): void => {
    // `$(cat <<'EOF'`: a heredoc is in sight already.
    for (const file of files.includes('<<') ? [] : (files.match(new RegExp(WORD, 'g')) ?? [])) {
      const name = file.replace(/["']/g, '')
      if (!name.startsWith('-') && name !== '/dev/null') {
        feeds.push({ file: name, at, onServer: server })
      }
    }
  }
  const fedAt = (at: number): boolean =>
    inCall(at) || (here(at) && onServer(at) && (quotedCall || calls.length === 0))
  for (const { 0: all, 1: file, index } of shell.matchAll(STDIN)) {
    const at = index + all.indexOf('<')
    if (fedAt(at) || container(at)) {
      add(file, at, fedAt(at))
    }
  }
  for (const { index } of shell.matchAll(FROM_PROCESS)) {
    if (fedAt(index)) {
      feeds.push({ file: '$', at: index, onServer: true })
    }
  }
  const elsewhere = RUNS_ELSEWHERE.test(shell)
    ? [...shell.matchAll(PIPED_ELSEWHERE)].map((match) => match.index)
    : []
  const ends = [...shell.matchAll(/[\n;&]|$/g)].map((match) => match.index)
  let pipe = 0
  let end = 0
  for (const { files, index } of pipedCats(shell)) {
    // `ssh h cat /var/log/x | tail`: the server reads its own file; only the next call may run it.
    if (RUNS_ELSEWHERE.test(stepBefore(shell, index))) {
      while (elsewhere[pipe] < index) {
        pipe++
      }
      while (ends[end] < index) {
        end++
      }
      if (here(index) && elsewhere[pipe] < ends[end]) {
        feeds.push({ file: '$', at: index, onServer: onServer(index) })
      }
      continue
    }
    if (here(index) && inside(index)) {
      add(files, index, onServer(index))
    }
  }
  for (const { 1: files, index } of shell.matchAll(SUBSTITUTED)) {
    // A single quote or a quoted heredoc hands the `$(` over as it is: the server reads its own file.
    if (opens(index).some((open) => /^<?'/.test(open))) {
      continue
    }
    const name = ASSIGNED.exec(shell.slice(Math.max(0, index - 80), index))?.[1]
    const uses = name ? [...shell.matchAll(new RegExp(`\\$\\{?${name}\\b`, 'g'))] : []
    const runs = [index, ...uses.map((use) => use.index)]
    if (runs.some((at) => inside(at))) {
      add(
        files,
        index,
        runs.some((at) => onServer(at))
      )
    }
  }
  return feeds
}

/** Every folder change before a step, and those it follows: one in a note or a subshell moves nobody else. */
function foldersBefore(shell: string, at: number): { all: string[]; seen: string[] } {
  const moves = [...shell.slice(0, at).matchAll(FOLDER_CHANGE)]
  const to = (move: RegExpExecArray): string => move[1].trim()
  const keys = keysOf(shell)
  return {
    all: moves.map(to),
    seen: moves
      .filter((move) => isWithin(keys, at, move.index + move[0].search(/cd|pushd/)))
      .map(to)
  }
}

/** The file's path from where the agent stands, or null when the text hides it. */
function pathOf(shell: string, { file, at }: Feed): string | null {
  const set = /^\$(?:(\w+)|\{(\w+)\})(?=\/|$)/.exec(file)
  const name = set?.[1] ?? set?.[2]
  const value = name && bindingsIn(shell, keysOf(shell)).get(name)
  const start = name === 'HOME' ? '~' : value && value.at < at ? value.value : null
  const path = set && start ? start + file.slice(set[0].length) : file
  if (/[$*?[\\]/.test(path)) {
    return null
  }
  const folders = foldersBefore(shell, at).seen
  if (/^[/~]/.test(path) || folders.length === 0) {
    return path
  }
  const folder = folders[0].replace(/["']/g, '')
  return folders.length === 1 && /^[^\s$*?[\\]+$/.test(folder) ? `${folder}/${path}` : null
}

/** The text of a file one step reads, by the path the step names; null when the path or the file is unsure. */
export function readFileAt(
  shell: string,
  file: string,
  at: number,
  cwd: string | null
): string | null {
  const path = pathOf(shell, { file: file.replace(/^\$PWD\//, ''), at, onServer: false })
  return path === null ? null : readScript(cwd, path)
}

/** Whether this command writes the file before it feeds it: by a heredoc alone, so its text is in sight. */
function writtenHere(shell: string, { file, at }: Feed): 'seen' | 'unsure' | 'no' {
  const name = file.split('/').at(-1) ?? file
  const steps = shell
    .slice(0, at)
    .split('\n')
    .filter((line) => line.includes(name))
  if (steps.length === 0) {
    return 'no'
  }
  return steps.every((line) => line.includes('<<') && !line.includes('>>')) ? 'seen' : 'unsure'
}

export function withFedScripts(shell: string, cwd: string | null): FedScripts {
  const bodies: string[] = []
  let unread = false
  for (const feed of feedsIn(shell)) {
    const written = writtenHere(shell, feed)
    if (written === 'seen') {
      continue
    }
    const path = pathOf(shell, feed)
    const body = path === null ? null : readScript(cwd, path)
    if (body !== null) {
      bodies.push(body)
    }
    const { all, seen } = foldersBefore(shell, feed.at)
    const isSure = written !== 'unsure' && (all.length < 2 || all.length === seen.length)
    // Why unsure too: what an earlier step makes of the file is not what is on the disk now.
    unread ||= feed.onServer && (body === null || !isSure)
  }
  return {
    text: [...bodies.map((body) => `: <<'FED_SCRIPT'\n${body}\nFED_SCRIPT\n`), shell].join(''),
    unread
  }
}
