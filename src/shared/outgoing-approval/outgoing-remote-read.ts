import { ENV_FILE } from './outgoing-remote-upload'

const SSH = String.raw`(?:/usr/bin/)?ssh[ \t]+(?:-T[ \t]+|-p[ \t]+\d+[ \t]+|-o[ \t]+BatchMode=yes[ \t]+)*[\w.][\w.@-]*[ \t]+`
const ENV_PATH = String.raw`[\w./-]*\.env(?:\.[\w-]+)*`
const ENV_ARG = String.raw`(?:${ENV_PATH}|"${ENV_PATH}"|'${ENV_PATH}')`
const FILE_TEST = String.raw`-[efrsdL][ \t]+${ENV_ARG}`
const STAT = String.raw`(?:stat[ \t]+|ls[ \t]+(?:-[ald]+[ \t]+)?)(?:--[ \t]+)?${ENV_ARG}`
const KEY_TEST = String.raw`grep[ \t]+-q[ \t]+(?:--[ \t]+)?(?:'\^[A-Za-z_]\w*='|"\^[A-Za-z_]\w*=")[ \t]+${ENV_ARG}`
const COMPOSE_PS = String.raw`docker[ \t]+compose[ \t]+--env-file(?:[ \t]+|=)${ENV_ARG}[ \t]+ps(?:[ \t]+(?:-[aq]|--all|--quiet))*`
const ENV_PROBE = String.raw`(?:test[ \t]+${FILE_TEST}|\[[ \t]+${FILE_TEST}[ \t]+\]|\[\[[ \t]+${FILE_TEST}[ \t]+\]\]|${STAT}|${KEY_TEST}|${COMPOSE_PS})`
const QUIET_REDIRECTS = String.raw`(?:[ \t]+[12]?(?:>>?[ \t]*/dev/null|>&[ \t]*[12-]))*`
const PROBE_STEP = String.raw`(?:${ENV_PROBE}${QUIET_REDIRECTS}|cd[ \t]+/[\w./-]*)`
const PROBE_SEQUENCE = new RegExp(
  String.raw`^[ \t\n]*${PROBE_STEP}(?:[ \t]*(?:&&|\|\||;|\n)[ \t\n]*${PROBE_STEP})*[ \t\n]*$`
)
const SSH_PROBE = new RegExp(
  String.raw`^${SSH}(?:'([^']+)'|"([^"]+)"|(${ENV_PROBE}))${QUIET_REDIRECTS}$`
)
// Why no ls, stat or test: they show a file's name, not the keys in it, unless xargs opens what ls names.
const CONTENT_READER =
  /(?:^|[\s;&|(])(?:[\w./-]*\/)?(?:cat|bat|head|tail|grep|egrep|rg|sed|awk|cut|less|more|strings|base64|xxd|od|dd|jq|yq|perl|ruby|python[\d.]*|node|curl|wget|source|eval|\.|docker\s+compose|ls(?=[^\n;&|]*\|[ \t]*xargs))(?=[ \t])[^\n;&|]*|<(?![<&(])[ \t]*[^\n;&|]*/g
const ENV_GLOB = /(?:^|[\s/'"=<>:@])\.env(?=[*?[])/
const COMPOSE_OPTION = String.raw`(?:[ \t]+(?:-f|--file|-p|--project-name|--project-directory)(?:=|[ \t]+)[\w./-]+)*`
const COMPOSE_ENV_OUTPUT = new RegExp(
  String.raw`(?:^|[\s/;&|(])docker[ \t]+compose${COMPOSE_OPTION}[ \t]+(?:--env-file(?:=|[ \t]+)[\w./-]+${COMPOSE_OPTION}[ \t]+config(?=$|[ \t\n;&|])|config(?=[ \t])[^\n;&|]*?[ \t]--environment(?=$|[ \t\n;&|]))`
)

// Owner 20.12: `set -a; . ./.env; set +a` loads keys without printing them, so it passes on its own.
const LOCAL_ENV = String.raw`(?:\./)?\.env(?:\.[\w-]+)*`
const DOTENV_LOAD = new RegExp(
  String.raw`(^|[;&|\n(])([ \t]*)(?:\.|source)[ \t]+(?:${LOCAL_ENV}|"${LOCAL_ENV}"|'${LOCAL_ENV}')(?=[ \t]*(?:$|[;&|\n)]))`,
  'g'
)
const STEP = String.raw`(?:^|[;&|\n('"])[ \t]*`
const STEP_END = String.raw`[ \t]*(?=$|[;&|\n)'"<>])`
// Why: a dump or a trace prints the loaded values, and after a cd the file may name another chat.
const LOAD_DISCLOSURE = new RegExp(
  String.raw`${STEP}(?:(?:env|set|export)${STEP_END}|export[ \t]+-p\b|(?:declare|typeset)[ \t]+-[a-zA-Z]*[px]|compgen[ \t]+-[ev]|printenv\b|set[ \t]+-[a-zA-Z]*[xv]|set[ \t]+-o[ \t]+(?:xtrace|verbose)|(?:[\w./-]*/)?(?:ba|z|k|da)?sh[ \t]+-[a-zA-Z]*[xv]|cd\b|pushd\b)`
)

function withoutDotenvLoads(command: string, remoteCall: RegExp): string {
  if (command.search(remoteCall) >= 0) {
    return command
  }
  const rest = command.replace(DOTENV_LOAD, '$1$2')
  return rest !== command && LOAD_DISCLOSURE.test(rest) ? command : rest
}

function hasEnvReference(text: string): boolean {
  return (
    ENV_FILE.test(text) ||
    ENV_GLOB.test(text) ||
    ENV_FILE.test(text.replace(/["'\\@]/g, ' ')) ||
    ENV_FILE.test(text.replace(/["'\\]/g, ''))
  )
}

function hasOnlyEnvProbes(command: string): boolean {
  const text = command.replace(/^[ \t\n]+|[ \t\n]+$/g, '')
  const ssh = SSH_PROBE.exec(text)
  // A probe exempts the command only when every step in the same shell is recognized.
  return PROBE_SEQUENCE.test(ssh?.[1] ?? ssh?.[2] ?? ssh?.[3] ?? text)
}

function holdsEnvAccess(raw: string, remoteCall: RegExp): boolean {
  const command = withoutDotenvLoads(raw.replace(/\\\r?\n/g, ''), remoteCall)
  const plain = command.replace(/["'\\]/g, '')
  if (COMPOSE_ENV_OUTPUT.test(plain)) {
    return true
  }
  if (!hasEnvReference(command)) {
    return false
  }
  const remoteAt = command.search(remoteCall)
  const access =
    (remoteAt >= 0 && hasEnvReference(command.slice(remoteAt))) ||
    [...plain.matchAll(CONTENT_READER)].some(([reader]) => hasEnvReference(reader))
  return access && !hasOnlyEnvProbes(raw)
}

export function envAccessRule(remoteCall: RegExp) {
  return {
    service: 'shell',
    operation: 'access a .env file',
    hold: 'other' as const,
    pattern: /^/,
    holds: (_segment: string, _command: string, _cwd: string | null, _at: number, raw: string) =>
      holdsEnvAccess(raw, remoteCall)
  }
}

// Why (owner 22.12): `2>&1`, `>&2` and `> /dev/null` write no file; a `.env` read next to one is no edit.
export const QUIET_REDIRECT = /\d*>>?&\s*[\d-]|\d*&?>>?\s*\/dev\/null\b/g
// Why (Codex 22.12, r2): any `>` writes a file (`a=1>>.env`, `x->f`) except a `<…>` placeholder in text
// (`sed "s/x/<ids>/"`); descriptor copies and /dev/null are dropped first.
const REDIRECT_OUT = /(?<!<[^\s<>'"]{1,40})>/
const WRITING_TOOL =
  /\bsed\s[^\n;|&]*-[a-zA-Z]*i\b|(?<![\w-])(?:tee|truncate|cp|mv|install|rsync|scp|dd|ln|rm)\s|\bfind\s[^\n;|&]*-delete\b/

/** The text writes, moves or deletes a file: a tool that does, or a redirect. */
export function writesFiles(text: string): boolean {
  return WRITING_TOOL.test(text) || REDIRECT_OUT.test(text.replace(QUIET_REDIRECT, ' '))
}

export function writesRemoteEnv(remoteText: string, command: string): boolean {
  return (
    ENV_FILE.test(remoteText) &&
    writesFiles(remoteText) &&
    (WRITING_TOOL.test(remoteText) || !hasOnlyEnvProbes(command))
  )
}

const SQL_CLIENT = String.raw`(?:docker[ \t]+exec[ \t]+(?:-i[ \t]+)?[\w.-]+[ \t]+)?psql(?:[ \t]+(?:-[XqAt]+|-[hUdp][ \t]+[\w.@/-]+))*`
const SQL_COMMAND_ARG = new RegExp(String.raw`^${SQL_CLIENT}[ \t]+-c[ \t]+(['"])([\s\S]+)\1$`)
const SQL_STDIN = new RegExp(String.raw`^${SQL_CLIENT}$`)
const SSH_SCRIPT = new RegExp(String.raw`^${SSH}(['"])([\s\S]+)\1$`)
const SSH_PREFIX = new RegExp(String.raw`^${SSH}`)
const SQL_HEREDOC = /^([^\n<]+)<<[ \t]*(['"])(\w+)\2[ \t]*\n([\s\S]*)\n\3$/

const COLUMN = String.raw`[a-z_]\w*(?:\.[a-z_]\w*)*`
const SQL_VALUE = String.raw`(?:-?\d+(?:\.\d+)?|'[\w .-]*')`
const PREDICATE = String.raw`${COLUMN}\s*(?:[<>]=?|<>|!=|=)\s*${SQL_VALUE}`
const SELECT = new RegExp(
  String.raw`^SELECT\s+(?:\*|COUNT\(\*\)|${COLUMN}(?:\s*,\s*${COLUMN})*)\s+FROM\s+${COLUMN}(?:\s+WHERE\s+${PREDICATE}(?:\s+(?:AND|OR)\s+${PREDICATE})*)?(?:\s+LIMIT\s+\d+)?\s*;?$`,
  'i'
)

function unwrapSsh(command: string): string {
  const script = SSH_SCRIPT.exec(command)
  return script && !script[2].includes(script[1]) ? script[2] : command
}

/** Only a literal SELECT handed to psql. Extra statements, client commands and expansions fall through. */
export function isExplicitSqlRead(command: string): boolean {
  const text = command.trim()
  const heredoc = SQL_HEREDOC.exec(text)
  if (heredoc) {
    const client = unwrapSsh(heredoc[1].trimEnd()).replace(SSH_PREFIX, '')
    return SQL_STDIN.test(client) && SELECT.test(heredoc[4].trim())
  }
  const query = SQL_COMMAND_ARG.exec(unwrapSsh(text))
  return !!query && !query[2].includes(query[1]) && SELECT.test(query[2].trim())
}
