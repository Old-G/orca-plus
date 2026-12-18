import { ENV_FILE } from './outgoing-remote-upload'

// Discard output and descriptor duplication have no file destination. Require a complete operand.
const QUIET_REDIRECT = />>?(?:[ \t]*\/dev\/null|&[ \t]*[12-])(?=$|[ \t\r\n;&|)]|['"]$)/g

function hasOtherOutputRedirect(command: string): boolean {
  return command.replace(QUIET_REDIRECT, '').includes('>')
}

const SSH = String.raw`(?:[\w./-]*/)?ssh[ \t]+(?:-T[ \t]+|-p[ \t]+\d+[ \t]+|-o[ \t]+BatchMode=yes[ \t]+)*[\w.][\w.@-]*[ \t]+`
const ENV_PATH = String.raw`[\w./-]*\.env(?:\.[\w-]+)*`
const ENV_ARG = String.raw`(?:${ENV_PATH}|"${ENV_PATH}"|'${ENV_PATH}')`
const READER_WORD = String.raw`(?:[^\s'"<>&|;()\\\x60$]+|"[^"\\\x60$\n]*"|'[^'\n]*')`
const STEP_START = String.raw`(?:^|[;\n&|])[ \t]*(?:${SSH}['"]?)?`
const WORD_END = String.raw`(?=$|[ \t\r\n;&|)]|['"]$)`
const ENV_READER = new RegExp(
  String.raw`${STEP_START}(?:(?:cat|grep|head|tail|stat|ls|test)[ \t]+(?:${READER_WORD}[ \t]+)*?${ENV_ARG}${WORD_END}|docker[ \t]+compose[ \t]+--env-file(?:[ \t]+|=)${ENV_ARG}(?=[ \t]+(?:config|ps|logs|images|top|version)[ \t]*(?:[12]?>|[;|&\n]|['"]?$)))`,
  'g'
)
const INDIRECT_ENV_USE =
  /\b(?:eval|source|xargs|parallel)\b|(?:^|[;&|\n])[ \t]*\.[ \t]|\b(?:curl|wget)\b[^\n;|]*\s(?:--data[\w-]*|--json|--form[\w-]*|--upload-file|-[dFT])(?:[=\s]|$)/
const UNKNOWN_PIPE = /(?<!\|)\|(?!\||[ \t]*&?[ \t]*(?:grep|head|tail|wc|cut|jq)(?:[ \t]|$))/

function hasOnlyEnvReaders(command: string): boolean {
  return (
    !INDIRECT_ENV_USE.test(command) &&
    !UNKNOWN_PIPE.test(command) &&
    !ENV_FILE.test(command.replace(ENV_READER, (match) => match.replace(ENV_FILE, ' ')))
  )
}

const WRITING_TOOL =
  /\bsed\s[^\n;|&]*-[a-zA-Z]*i\b|\b(?:tee|truncate|cp|mv|install|rsync|scp|dd|ln|rm)\s/

export function writesRemoteEnv(remoteText: string, command: string): boolean {
  return (
    ENV_FILE.test(remoteText) &&
    (WRITING_TOOL.test(remoteText) ||
      (remoteText.includes('>') &&
        (hasOtherOutputRedirect(command) || !hasOnlyEnvReaders(command))))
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
