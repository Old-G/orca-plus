// Custom build (remote-own-work, plan 15.17; approve-short-list, owner 22.12): what is the agent's own on a
// server — the owner's hosts and work folders from HQ autonomy.yaml `remote_no_approve`, and temp paths.
import type { HqRemoteNoApprove } from '../hq-autonomy'
import { namesLocalPlaces } from './outgoing-local-places'
import { seenFrom } from './outgoing-own-text'
import {
  callsOtherEngine,
  localContainers,
  serverPlaces,
  serverText,
  SSH_CALL,
  sshHost
} from './outgoing-remote-scope'
import { bindingsIn, contextKeys, readWords, type Binding, type Word } from './outgoing-shell-words'

let own: Required<HqRemoteNoApprove> = { hosts: [], rmPaths: [], containers: [] }

/** Patterns too broad to mean the agent's own things are dropped: autonomy.yaml is a plain file. */
export function setRemoteNoApprove(config: HqRemoteNoApprove | null): void {
  own = {
    hosts: (config?.hosts ?? []).filter((host) => /^[\w.-]{3,}$/.test(host)),
    rmPaths: (config?.rmPaths ?? []).filter(
      (path) => /^~?\/[^*]*\*?$/.test(path) && path.replace(/^~?\/|\*$/g, '') !== ''
    ),
    containers: (config?.containers ?? []).filter((name) => /^\*?[\w.-]{3,}\*?$/.test(name))
  }
}

/** A container of the agent's own probes, by its name in the same list. */
export function isProbeContainer(name: string): boolean {
  return own.containers.some((pattern) => {
    const text = pattern.replace(/^\*|\*$/g, '')
    return pattern.startsWith('*')
      ? pattern.endsWith('*')
        ? name.includes(text)
        : name.endsWith(text)
      : pattern.endsWith('*')
        ? name.startsWith(text)
        : name === text
  })
}

const COPY_CALL = /(?:^|[\s;&|(\x60{"'/])(?:scp|rsync)\s[^\n;|&]*/g
const COPY_HOST = /[\s'"](?:[\w.-]+@)?([\w.-]+):(?!\/\/)/g
// Why beside namesLocalPlaces (review of #335): a function, an array or `read` hands an address on unseen.
const SETS_ADDRESS = /\w=["']?[\w.@-]+:(?!\/\/)/
const DRY_RUN = /^(?:-[a-zA-Z]*n[a-zA-Z]*|--dry-run|--list-only)$/

/**
 * An scp or rsync sends something to a server.
 * Why by what a download looks like: that ends in one plain place on this machine; every spelling of an
 * upload (quotes, a space in the path, `scp://`, a variable host) has a colon in or near its end, or is
 * a variable alone.
 */
export function sendsToServer(command: string): boolean {
  return [...command.matchAll(COPY_CALL)].some(({ 0: call, index }) => {
    const words = call
      .replace(/\s#.*$|\d?[<>]+&?\s*\S*/g, ' ')
      .trim()
      .split(/\s+/)
    const last = words.at(-1) ?? ''
    if (words[0].endsWith('rsync') && words.some((word) => DRY_RUN.test(word))) {
      return false
    }
    if (!words.some((word) => word.includes(':'))) {
      // Why not every variable: rsync also copies here, `rsync -a dist/ "$TMP"`; scp never needs to.
      return (
        /^["']?\$/.test(last) &&
        (!words[0].endsWith('rsync') ||
          SETS_ADDRESS.test(command) ||
          !namesLocalPlaces(last, command) ||
          !namesLocalPlaces(last, seenFrom(command, index)))
      )
    }
    return (
      // Why the quotes: an odd one closes a place whose path has a space in it.
      (last.match(/['"]/g) ?? []).length % 2 === 1 ||
      words.some((word, at) => word.includes(':') && /^(?:-|$)/.test(words[at + 1] ?? ''))
    )
  })
}

// Why: the ssh rsync is told to use names no host; the copy's own address does.
const RSYNC_SHELL = /\s(?:-\w*e|--rsh)(?:=|[ \t]+)(?:"ssh\b[^"\n]*"|'ssh\b[^'\n]*'|ssh(?=\s))/g

/** Every call to a server goes to a host on the owner's list; one the text hides does not. */
export function goesOnlyToOwnHosts(text: string): boolean {
  const command = text.replace(RSYNC_SHELL, ' ')
  const hosts = [
    ...[...command.matchAll(SSH_CALL)].map((call) => sshHost(command, call.index + call[0].length)),
    ...[...command.matchAll(COPY_CALL)].flatMap(([call]) => {
      const found = [...call.matchAll(COPY_HOST)].map((match) => match[1])
      // A copy with no colon and no variable stays on this machine.
      return found.length > 0 || !/[:$]/.test(call) ? found : [null]
    })
  ]
  return (
    hosts.length > 0 &&
    hosts.every((host) => host !== null && own.hosts.includes(host)) &&
    !callsOtherEngine(command)
  )
}

// Why a named first letter: `/tmp/x*` is the agent's scratch, `/tmp/*` and `/tmp/.x` are everyone's, and
// `/tmp/$X` is all of it when the variable is empty.
const TEMP_PATH = /^(?:\/private)?\/(?:var\/)?tmp\/[\w{@+-]/
const HIDDEN = /\$\(|\x60|(?:^|\/)\.\.(?:\/|$)/

const MKTEMP = Symbol('mktemp')

/** What `rm` gets for this word: a path, MKTEMP for a whole-word `mktemp` variable, or null. */
function resolve(
  word: Word,
  bindings: Map<string, Binding>,
  keys: string[]
): string | typeof MKTEMP | null {
  const ref = word.quote === "'" ? null : /^\$(?:(\w+)|\{(\w+)\})(.*)$/.exec(word.text)
  if (!ref) {
    return /[$`\\]/.test(word.text) ? null : word.text
  }
  const binding = bindings.get(ref[1] ?? ref[2])
  const rest = ref[3]
  if (
    !binding ||
    binding.at > word.at ||
    binding.context !== keys[word.at] ||
    /[$`\\]/.test(rest)
  ) {
    return null
  }
  // Why: a failed mktemp leaves the variable empty, and `$D/x` would then name `/x`.
  if (binding.value === null) {
    return rest === '' ? MKTEMP : null
  }
  // Why: `${S}x` names a sibling of the path set, not something in it.
  return rest === '' || rest.startsWith('/') ? binding.value + rest : null
}

function isListed(path: string): boolean {
  return own.rmPaths.some((pattern) => {
    const prefix = pattern.replace(/\*$/, '')
    const rest = path.slice(prefix.length)
    return pattern === prefix
      ? path === pattern
      : // Why: `~/tmp/*` names the folders in it, not every one at once.
        path.startsWith(prefix) && rest !== '' && !/^[*?[/]/.test(rest)
  })
}

const REMOVE = /(?<![\w.-])(?:rm|find)(?=\s)/g
const RECURSIVE = /^(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)$/
const DATABASE_FILE = /\.(?:db|sqlite3?|mdb|rdb)\b/
// Why: what was moved, linked or mounted under a temp name goes with it (security review, 04.11), and
// xargs hands `rm` more names than the text shows.
const MOVES_DATA =
  /(?:^|[\s;&|('"/])(?:mv|ln|mount|xargs)\s|\b(?:docker|podman(?:-remote)?|nerdctl)\s[^\n;|&]*\b(?:run|create)\s[^\n;|&]*\s(?:-v|--volume|--mount)[=\s]/

/**
 * Something on a server or in a container is deleted for good: a folder (`rm -r`, `find … -delete`) or a database file that is
 * neither temporary nor in a work folder on the list.
 */
export function removesServerData(command: string): boolean {
  const keys = contextKeys(command)
  const onServer = serverPlaces(command, keys, true)
  const removals = [...command.matchAll(REMOVE)].filter(({ index }) => onServer(index))
  if ([...command.matchAll(/\brmtree\s*\(/g)].some(({ index }) => onServer(index))) {
    return true
  }
  if (removals.length === 0) {
    return false
  }
  const bindings = bindingsIn(command, keys)
  // Why not in a container here: the list is about folders on the owner's servers, whoever else is called.
  const listed = goesOnlyToOwnHosts(command)
  const isLocal = listed ? localContainers(command, keys) : null
  const moved = MOVES_DATA.test(serverText(command, true))
  const isOwn = (word: Word): boolean => {
    const path = resolve(word, bindings, keys)
    const text = typeof path === 'string' ? path : word.text
    return (
      path === MKTEMP ||
      (!HIDDEN.test(text) &&
        (TEMP_PATH.test(text) ||
          (!isLocal?.(word.at) && listed && path !== null && isListed(text))))
    )
  }
  return removals.some(({ index: at, 0: tool }) => {
    const words = readWords(command, at + tool.length)
    if (!words) {
      const call = /^[^\n;|&]*/.exec(command.slice(at))?.[0] ?? ''
      return (tool === 'find' ? /\s-delete\b/ : /\s(?:-[a-z]*r|--recursive)/i).test(call)
    }
    const options = words.filter((word) => word.quote === '' && word.text.startsWith('-'))
    const targets = words.filter((word) => !word.redirect && !options.includes(word))
    if (tool === 'find') {
      const folders = targets.filter((word) => word.at < (options[0]?.at ?? Infinity))
      return (
        options.some((word) => word.text === '-delete') &&
        (folders.length === 0 || moved || !folders.every(isOwn))
      )
    }
    return options.some((word) => RECURSIVE.test(word.text))
      ? targets.length === 0 || moved || !targets.every(isOwn)
      : targets.some((word) => DATABASE_FILE.test(word.text) && !isOwn(word))
  })
}
