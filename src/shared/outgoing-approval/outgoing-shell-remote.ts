// Custom build (outgoing-approval): when a shell call counts as a delete or a write on a server.
import { isOwnRemoteWork, REMOTE_DESTRUCTION } from './outgoing-remote-own-rules'
import { isExplicitSqlRead, writesRemoteEnv } from './outgoing-remote-read'
import { CLI_OPTIONS, SCHEMA_MIGRATION, writesSql } from './outgoing-remote-write'

// Why: a command word starts the text or follows a separator, a subshell, whitespace, a quote
// (`bash -c "git push"`) or a path (`/usr/bin/ssh`).
export const START = String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()`
// Why kubectl exec (Codex 14.12): a command run in a cluster pod runs on a server too — and so does one
// handed to a new pod (`kubectl run … -- cmd`, `kubectl create job … -- cmd`, round 6).
export const REMOTE_CALL = new RegExp(
  String.raw`${START}(?:ssh|psql|mysql|mongosh|kubectl\s+${CLI_OPTIONS}(?:exec|run|debug|create\s+${CLI_OPTIONS}(?:job|cronjob|deployment|deploy)))\s`
)

// Custom build (gate-narrow, owner 17.10): an ssh control call runs nothing on the server.
// Why: only when nothing follows the host — `ssh -O check host <command>` must not pass a command.
const SSH_CONTROL =
  /^(?:\S*\/)?ssh\s+(?:(?:-[oFiSpl]\s+\S+|-\S+)\s+)*-O\s*(?:check|exit|stop|cancel)\s+[\w.@-]+$/
const DB_CLIENT = /^(?:\S*\/)?(?:psql|mysql|mongosh)\s/
const DB_HOST = /(?:\s-h\s*|--host[=\s]+)['"]?([^\s'"]+)/gi
// Why: a URI, a conninfo string or a variable can name another server that -h does not override.
const DB_OTHER_TARGET = /:\/\/|(?<![-\w])(?:host|hostaddr|service)\s*=|[$`]/i
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** The command names exactly one host, a loopback one, and nothing else that could pick a server. */
function onlyLoopbackDb(segment: string): boolean {
  const hosts = [...segment.matchAll(DB_HOST)].map((match) => match[1] ?? '')
  return (
    hosts.length === 1 && LOOPBACK.has(hosts[0].toLowerCase()) && !DB_OTHER_TARGET.test(segment)
  )
}

export function holdsRemoteDestruction(segment: string, command: string): boolean {
  const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
  if (SSH_CONTROL.test(call)) {
    return false
  }
  // Why: a database on this machine (a test container on loopback) is not a server.
  if (DB_CLIENT.test(call) && onlyLoopbackDb(call) && !/(?:^|[\s/;&|("'])ssh\s/.test(command)) {
    return false
  }
  // Custom build (gate-narrow, remote-own-work): /tmp cleanups and the owner's listed deploys pass.
  return (
    REMOTE_DESTRUCTION.test(command) && !isExplicitSqlRead(command) && !isOwnRemoteWork(command)
  )
}

const SSH_ANYWHERE = /(?:^|[\s/;&|(\x60{"'])ssh\s/
/** A write lands on a server: an ssh call, or a database client that names a non-loopback host. */
export function holdsRemoteWrite(segment: string, command: string, raw: string): boolean {
  const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
  if (SSH_CONTROL.test(call) || isExplicitSqlRead(command)) {
    return false
  }
  if (DB_CLIENT.test(call) && !SSH_ANYWHERE.test(command)) {
    return !onlyLoopbackDb(call) && writesSql(command)
  }
  return (
    SCHEMA_MIGRATION.test(command) ||
    writesSql(command) ||
    // Why from the first server call on: a local `.env` read into a temp file before it is no server edit.
    writesRemoteEnv(command.slice(Math.max(0, command.search(REMOTE_CALL))), raw)
  )
}

/** Custom build (auto-approve): some call reaches a server — ssh, a pod, or a database client off loopback. */
export function reachesServer(command: string): boolean {
  if (SSH_ANYWHERE.test(command)) {
    return true
  }
  return command
    .split(/[\n;&|]+/)
    .filter((segment) => REMOTE_CALL.test(`${segment} `))
    .some((segment) => {
      const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
      return !(DB_CLIENT.test(call) && onlyLoopbackDb(call))
    })
}
