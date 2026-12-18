import { ENV_FILE } from './outgoing-remote-upload'

// Discard output and descriptor duplication have no file destination. Require a complete operand.
const QUIET_REDIRECT = />>?(?:[ \t]*\/dev\/null|&[ \t]*[12-])(?=$|[ \t\r\n;&|)]|['"]$)/g

function hasOtherOutputRedirect(command: string): boolean {
  return command.replace(QUIET_REDIRECT, '').includes('>')
}

const SSH = String.raw`(?:[\w./-]*/)?ssh[ \t]+(?:-T[ \t]+|-p[ \t]+\d+[ \t]+|-o[ \t]+BatchMode=yes[ \t]+)*[\w.][\w.@-]*[ \t]+`
const ENV_PATH = String.raw`[\w./-]*\.env(?:\.[\w-]+)*`
const ENV_ARG = String.raw`(?:${ENV_PATH}|"${ENV_PATH}"|'${ENV_PATH}')`
const STEP_START = String.raw`(?:^|[;\n&|])[ \t]*(?:${SSH}['"]?)?`
const FILE_TEST = String.raw`-[efrsdL][ \t]+${ENV_ARG}`
const STAT = String.raw`(?:stat[ \t]+|ls[ \t]+(?:-[ald]+[ \t]+)?)(?:--[ \t]+)?${ENV_ARG}`
const KEY_TEST = String.raw`grep[ \t]+-q[ \t]+(?:--[ \t]+)?(?:'\^[A-Za-z_]\w*='|"\^[A-Za-z_]\w*=")[ \t]+${ENV_ARG}`
const COMPOSE_PS = String.raw`docker[ \t]+compose[ \t]+--env-file(?:[ \t]+|=)${ENV_ARG}[ \t]+ps(?:[ \t]+(?:-[aq]|--all|--quiet))*`
const PROBE_REDIRECT = String.raw`[12]?(?:>>?[ \t]*/dev/null|>&[ \t]*[12-])`
const PROBE_TRAILER = String.raw`(?:[ \t]+${PROBE_REDIRECT})*[ \t]*`
const PROBE_END = String.raw`(?=${PROBE_TRAILER}(?:['"]${PROBE_TRAILER})?(?:[;|&\n]|$))`
const ENV_PROBE = new RegExp(
  String.raw`${STEP_START}(?:test[ \t]+${FILE_TEST}|\[[ \t]+${FILE_TEST}[ \t]+\]|\[\[[ \t]+${FILE_TEST}[ \t]+\]\]|${STAT}|${KEY_TEST}|${COMPOSE_PS})${PROBE_END}`,
  'g'
)
const INDIRECT_ENV_USE =
  /[<>$]\(|`|\$(?:_\b|\{_\})|\b(?:eval|source|xargs|parallel|alias|function)\b|\b(?:PATH|BASH_ENV|ENV)=|\b(?:test|stat|ls|grep|docker)\s*\(\s*\)|(?:^|[;&|\n])[ \t]*\.[ \t]|\b(?:curl|wget)\b[^\n;|]*\s(?:--data[\w-]*|--json|--form[\w-]*|--upload-file|-[dFT])(?:[=\s]|$)/
const UNKNOWN_PIPE = /(?<!\|)\|(?!\||[ \t]*&?[ \t]*(?:grep|head|tail|wc|cut|jq)(?:[ \t]|$))/
const CONTENT_READER =
  /(?:^|[\s;&|(])(?:[\w./-]*\/)?(?:cat|bat|head|tail|grep|egrep|rg|sed|awk|cut|less|more|strings|base64|xxd|od|dd|jq|yq|perl|ruby|python[\d.]*|node|curl|wget|ls|stat|source|eval|\.|docker\s+compose)(?=[ \t])[^\n;&|]*|<(?![<&(])[ \t]*[^\n;&|]*/g
const ENV_GLOB = /(?:^|[\s/'"=<>:@])\.env(?=[*?[])/
const COMPOSE_OPTION = String.raw`(?:[ \t]+(?:-f|--file|-p|--project-name|--project-directory)(?:=|[ \t]+)[\w./-]+)*`
const COMPOSE_ENV_OUTPUT = new RegExp(
  String.raw`(?:^|[\s/;&|(])docker[ \t]+compose${COMPOSE_OPTION}[ \t]+(?:--env-file(?:=|[ \t]+)[\w./-]+${COMPOSE_OPTION}[ \t]+config(?=$|[ \t\n;&|])|config(?=[ \t])[^\n;&|]*?[ \t]--environment(?=$|[ \t\n;&|]))`
)

function hasEnvReference(text: string): boolean {
  return (
    ENV_FILE.test(text) ||
    ENV_GLOB.test(text) ||
    ENV_FILE.test(text.replace(/["'\\@]/g, ' ')) ||
    ENV_FILE.test(text.replace(/["'\\]/g, ''))
  )
}

function hasOnlyEnvProbes(command: string): boolean {
  return (
    !INDIRECT_ENV_USE.test(command) &&
    !UNKNOWN_PIPE.test(command) &&
    !hasEnvReference(command.replace(ENV_PROBE, (match) => match.replace(ENV_FILE, ' ')))
  )
}

function holdsEnvAccess(command: string, remoteCall: RegExp): boolean {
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
  return access && !hasOnlyEnvProbes(command)
}

export function envAccessRule(remoteCall: RegExp) {
  return {
    service: 'shell',
    operation: 'access a .env file',
    pattern: /^/,
    holds: (_segment: string, command: string) => holdsEnvAccess(command, remoteCall)
  }
}

const WRITING_TOOL =
  /\bsed\s[^\n;|&]*-[a-zA-Z]*i\b|\b(?:tee|truncate|cp|mv|install|rsync|scp|dd|ln|rm)\s/

export function writesRemoteEnv(remoteText: string, command: string): boolean {
  return (
    ENV_FILE.test(remoteText) &&
    (WRITING_TOOL.test(remoteText) ||
      (remoteText.includes('>') && (hasOtherOutputRedirect(command) || !hasOnlyEnvProbes(command))))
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
