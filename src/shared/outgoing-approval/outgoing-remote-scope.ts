// Custom build (remote-own-work, security review 02.11): where a step of a command runs — on a server or
// on this machine — and which host an ssh call names.
import { contextKeys } from './outgoing-shell-words'

// Why not every `ssh`: in «ssh — see the skill» or «ssh host: docker logs» it is a word, no host is
// spelled with a dash, a comma or letters outside ASCII.
export const SSH_WORD = String.raw`ssh(?=\s)(?!\s+(?:\S*[^\x20-\x7e\s]|[\w.@-]+[:,](?:\s|$)))`
export const SSH_CALL = new RegExp(String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()${SSH_WORD}\s+`, 'g')

// An engine's own options that take a value as a word of its own, before the one that names the machine; bounded to stay linear.
const ENGINE_VALUE = String.raw`(?:--(?:config|log-level|tls(?:cacert|cert|key)|root|runroot|identity|file|project-name|project-directory|env-file|profile)|-[lfp])\s`
const ENGINE_OPTIONS = String.raw`(?:${ENGINE_VALUE}\s*\S+\s+|(?!${ENGINE_VALUE})-{1,2}[\w-]+(?:=\S+)?\s+){0,20}?`
// Why kubectl and an engine elsewhere: what they are given runs on that machine too.
const SERVER_CALL = new RegExp(
  String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()(?:${SSH_WORD}|kubectl(?=\s)|docker(?:-compose)?\s+${ENGINE_OPTIONS}(?:-H|--host|--context|-c)(?=[\s=])|podman\s+${ENGINE_OPTIONS}(?:--connection|-c|--url|--remote|-r)(?=[\s=]))`,
  'g'
)
// What runs in a container here; bounded, so a long line of engine names stays cheap to read.
const CONTAINER_CALL =
  /(?:^|[\s;&|(\x60{"'/])(?:docker|podman|nerdctl)(?:-compose)?\s(?:[^\n;|&]{0,400}?\s)?(?:exec|run|create)(?=\s)/g
// Why: every call is followed to its end; past this many the whole command counts as run on a server.
export const MAX_CALLS = 100
const ENGINE_ELSEWHERE =
  /\b(?:DOCKER_(?:HOST|CONTEXT)|CONTAINER_(?:HOST|CONNECTION))=|\bdocker\s+context\s+use\b/

/** A cluster or a Docker engine elsewhere is called: which machine that is, the text does not say. */
export function callsOtherEngine(command: string): boolean {
  return (
    ENGINE_ELSEWHERE.test(command) ||
    [...command.matchAll(SERVER_CALL)].some(([call]) => /kubectl|docker|podman/.test(call))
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
    (call) => call.index + call[0].search(/ssh|kubectl|docker|podman/)
  )
  const inside = containers
    ? [...command.matchAll(CONTAINER_CALL)].map(({ index }) => index + 1)
    : []
  if (
    ENGINE_ELSEWHERE.test(command) ||
    calls.some((at) => keys[at]) ||
    calls.length + inside.length > MAX_CALLS
  ) {
    return () => true
  }
  const spans = [...calls, ...inside].map((at) => [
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
