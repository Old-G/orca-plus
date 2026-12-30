// Custom build (remote-own-work, security review 02.11): where a step of a command runs — on a server or
// on this machine — and which host an ssh call names.
import { contextKeys } from './outgoing-shell-words'

// Why not every `ssh`: in «ssh — see the skill» or «ssh host: docker logs» it is a word, no host is
// spelled with a dash, a comma or letters outside ASCII.
export const SSH_WORD = String.raw`ssh(?=\s)(?!\s+(?:\S*[^\x20-\x7e\s]|[\w.@-]+[:,](?:\s|$)))`
export const SSH_CALL = new RegExp(String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()${SSH_WORD}\s+`, 'g')

// Why kubectl and a Docker engine elsewhere: what they are given runs on that machine too.
const SERVER_CALL = new RegExp(
  String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()(?:${SSH_WORD}|kubectl(?=\s)|docker(?:-compose)?\s+(?:-{1,2}[\w-]+(?:=\S+)?\s+)*?(?:-H|--host|--context|-c)(?=[\s=]))`,
  'g'
)
// Why: every call is followed to its end; past this many the whole command counts as run on a server.
export const MAX_CALLS = 100
const ENGINE_ELSEWHERE = /\bDOCKER_(?:HOST|CONTEXT)=|\bdocker\s+context\s+use\b/

/** A cluster or a Docker engine elsewhere is called: which machine that is, the text does not say. */
export function callsOtherEngine(command: string): boolean {
  return (
    ENGINE_ELSEWHERE.test(command) ||
    [...command.matchAll(SERVER_CALL)].some(([call]) => /kubectl|docker/.test(call))
  )
}

/** Still in the quotes or parentheses the call stands in, or deeper. */
function inContext(key: string | undefined, call: string): boolean {
  return !call || key === call || !!key?.startsWith(`${call},`)
}

export function endOfCall(command: string, keys: string[], from: number): number {
  let end = from
  while (
    end < command.length &&
    inContext(keys[end], keys[from]) &&
    !(
      keys[end] === keys[from] &&
      /[\n;&|)]/.test(command[end]) &&
      command[end - 1] !== '\\' &&
      !(command[end] === '&' && (command[end - 1] === '>' || command[end + 1] === '>'))
    )
  ) {
    end++
  }
  return end
}

const CONTAINER_CALL = /(?<![\w.-])(?:docker|podman|nerdctl)(?:-compose)?\s/g
const VERBS = ['exec', 'run', 'create']
// One shell word; `'\''…'\''` and `\"…\"` are a quote inside an outer one.
const WORD =
  /(?:'\\''[\s\S]*?'\\''|\\(["'])[\s\S]*?\\\1|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[^\r\n]|[^\s"'\\])+/g

/** The call up to its verb, which no option's value is; where that is unsure, up to the first word that reads as one. */
function headOf(call: string, verbs: readonly string[]): string | undefined {
  const looks = [...call.matchAll(new RegExp(String.raw`\s(?:${verbs.join('|')})(?=\s)`, 'g'))]
  const ends = looks.map(({ 0: word, index }) => index + word.length)
  const last = ends.at(-1) ?? 0
  let before = ''
  for (const { 0: word, index } of call.slice(0, last).matchAll(WORD)) {
    // Why: `--config run` names a value, `-D run` a verb, and the option does not say which.
    if (verbs.includes(word) && !/^-[^=]*$/.test(before) && ends.includes(index + word.length)) {
      return call.slice(0, index + word.length)
    }
    before = word
  }
  return last ? call.slice(0, ends[0]) : undefined
}

// More follows the closing quote (`'a'\''b'`, `"a" b`: ssh joins them), unless it only closes an outer quote.
const JOINED = /^['"](?!["']?[ \t]*(?:\d?[\r\n;&|()<>]|$))/

/** The engine call here; to the end of the text where quotes leave its own end unsure. */
function callAt(shell: string, keys: string[], at: number): string {
  const end = endOfCall(shell, keys, at)
  const call = shell.slice(at, end)
  const unsure = /\\["']/.test(call) || JOINED.test(shell.slice(end - 1))
  return unsure ? shell.slice(at) : call
}

/** `head` runs from the engine's name to its verb: exec, run or create. */
type ContainerCall = { at: number; head: string; call: string }

/** Every call that runs something in a container; null when there are too many to follow. */
export function containerCalls(
  command: string,
  keys: string[],
  verbs: readonly string[] = VERBS
): ContainerCall[] | null {
  const found = [...command.matchAll(CONTAINER_CALL)]
  if (found.length > MAX_CALLS) {
    return null
  }
  return found.flatMap(({ index }) => {
    const call = callAt(command, keys, index)
    const head = headOf(call, verbs)
    return head ? [{ at: index, head, call }] : []
  })
}

/** An option before the verb that names another machine, however its value is spelled. */
export const NAMES_ENGINE = /\s(?:-H|-c|-r|--host|--context|--connection|--url|--remote)/

/** Something runs in a container on an engine an option names, whatever options stand before that one. */
export function runsOnNamedEngine(command: string): boolean {
  return (
    /docker|podman|nerdctl/.test(command) &&
    (containerCalls(command, contextKeys(command))?.some(({ head }) => NAMES_ENGINE.test(head)) ??
      true)
  )
}

/** Where the call's text starts: what a pipe feeds it (`echo 'rm -r x' | ssh h sh`) runs there too. */
function startOfCall(command: string, keys: string[], from: number): number {
  let start = from
  while (start > 0) {
    const before = start - 1
    const ch = command[before]
    const separates = keys[before] === keys[from] && /[\n;&|()]/.test(ch)
    const pipe = ch === '|' && command[before - 1] !== '|' && command[before + 1] !== '|'
    if ((separates && !pipe) || !inContext(keys[before], keys[from])) {
      break
    }
    start--
  }
  return start
}

/**
 * Whether the text at an index runs on a server: in an ssh, kubectl or remote Docker call up to its end,
 * or in a heredoc (withoutFileText left only those something runs). In `ssh h true; rm -rf dist` the rm
 * runs here. A call inside a quote or `$(…)` may be fed to another shell, so then everything counts.
 * `containers`: a container on this machine counts as a server, its data is as lost.
 */
export function serverPlaces(
  command: string,
  keys: string[],
  containers = false
): (at: number) => boolean {
  const calls = [...command.matchAll(SERVER_CALL)].map(
    (call) => call.index + call[0].search(/ssh|kubectl|docker/)
  )
  const inside = containers ? containerCalls(command, keys) : []
  if (
    ENGINE_ELSEWHERE.test(command) ||
    calls.some((at) => keys[at]) ||
    inside === null ||
    calls.length + inside.length > MAX_CALLS
  ) {
    return () => true
  }
  const spans = [...calls, ...inside.map(({ at }) => at)].map((at) => [
    startOfCall(command, keys, at),
    endOfCall(command, keys, at)
  ])
  return (at) =>
    spans.length > 0 &&
    ((keys[at] ?? '').includes('<') || spans.some(([from, to]) => from <= at && at < to))
}

/** What the servers run; a redirect after the call writes a file on this machine, not there. */
export function serverText(command: string, containers = false): string {
  const keys = contextKeys(command)
  const onServer = serverPlaces(command, keys, containers)
  return command
    .split('')
    .map((ch, at) => (ch === '\n' || (onServer(at) && (keys[at] || ch !== '>')) ? ch : ' '))
    .join('')
}

const SSH_FLAGS = '46AaCfGgKkMNnqsTtVvXxYy'
const SSH_SAFE_VALUE_OPTIONS = 'ilOopLRD'
const SSH_SAFE_CONFIG =
  /^(?:ControlPath|ControlMaster|ControlPersist|BatchMode|ConnectTimeout|ConnectionAttempts|ServerAliveInterval|ServerAliveCountMax|StrictHostKeyChecking|ExitOnForwardFailure|LogLevel)[=\s]/i

/** The host of the ssh call whose options start at `from`, or null when it cannot be read. */
export function sshHost(command: string, from: number): string | null {
  // Why one word at a time: the host is among the first, and a long command holds many calls.
  const words = command.slice(from).matchAll(/\S+/g)
  const next = (): string => words.next().value?.[0] ?? ''
  for (let word = next(); word; word = next()) {
    // Why: `-o "HostName=…"` is the same option to ssh once the shell drops the quotes.
    const token = word.replace(/['"]/g, '')
    if (!token.startsWith('-')) {
      const host = /^(?:[\w.-]+@)?([\w.-]+)$/.exec(word.replace(/["';&|)]+$/, ''))?.[1] ?? null
      // Why: ssh also reads options given after the host, and one may name another machine.
      return /^['"]?-/.test(next()) ? null : host
    }
    // Why: walked like getopt; any option off this short list may send ssh somewhere else.
    for (let c = 1; c < token.length; c++) {
      const letter = token[c]
      if (SSH_FLAGS.includes(letter)) {
        continue
      }
      if (!SSH_SAFE_VALUE_OPTIONS.includes(letter)) {
        return null
      }
      const value = token.slice(c + 1) || next().replace(/['"]/g, '')
      if (letter === 'o' && !SSH_SAFE_CONFIG.test(value)) {
        return null
      }
      break
    }
  }
  return null
}
