// Custom build (approve-short-list, lead 22.12): a write to the database that keeps the owner's own answers;
// it could approve anything.
import { withoutProvenReads } from './outgoing-approvals-read'
import { writesSql } from './outgoing-remote-write'
import { runsUnseenSql } from './outgoing-shell-remote'

// Why anchored: one look at the whole command, however many times it names the database.
export const APPROVALS_DB = /^[\s\S]*?orca-plus-pulse\.db/
const OPENS_DATABASE = /\bsqlite3[ \t][^\n;|&]*|\bconnect\([^\n]*/g
const READ_ONLY = /mode=ro\b|immutable=1|-readonly\b/
const COPIES = String.raw`(?:\b(?:cp|mv|ln|rm|dd|rsync|truncate)\s|>)`
const DOT_COPIES = String.raw`\.(?:ba|sa|cl)[a-z]*(?=\s)`
/**
 * The path is what a copy or a redirect writes (it stands last), or sqlite3's `.backup`, `.save`, `.clone`.
 * Why each look stops at the next such word: that one is judged itself, and a long line stays cheap to read.
 */
const writesOver = (path: string): RegExp =>
  new RegExp(
    String.raw`${COPIES}(?:(?!${COPIES})[^\n;|&])*${path}['"]?(?:\s*(?:$|[\n;|&)])|\s+\d?[<>])` +
      String.raw`|${DOT_COPIES}(?:(?!${DOT_COPIES})(?:\s"|[^\n;|&"]))*${path}(?![\w./-])`
  )
const REPLACES_APPROVALS_DB = writesOver(String.raw`orca-plus-pulse\.db`)

/** The database's path sits in a variable, and that variable is what a copy or a redirect writes. */
function replacesApprovalsDbByName(command: string): boolean {
  const name = /(\w+)=["']?[^\n"';]*orca-plus-pulse\.db/.exec(command)?.[1]
  return !!name && writesOver(String.raw`\$\{?${name}\}?`).test(command)
}

/** Why each call (review 22.12): one read-only label excused the next call, which wrote. */
function onlyReadsDatabases(command: string): boolean {
  const calls = command.match(OPENS_DATABASE) ?? []
  return calls.length > 0 && calls.every((call) => READ_ONLY.test(call))
}

const mayWrite = (text: string): boolean => writesSql(text) || runsUnseenSql(text)

/**
 * Proven reads aside, nothing writes, opens a database or names this one: a script beside them that is given
 * its path keeps the card. Why `eval` and `source`: they may set the database's variable anew.
 */
function onlyProvenReads(command: string, cwd: string | null): boolean {
  const rest = withoutProvenReads(command, cwd)
  return (
    rest !== null &&
    !/pulse\.db/.test(rest) &&
    !/(?:^|[\s;&|(])(?:eval|source|\.)\s/.test(rest) &&
    !mayWrite(rest) &&
    (rest.match(OPENS_DATABASE) ?? []).every((call) => READ_ONLY.test(call))
  )
}

export function writesApprovalsDb(command: string, cwd: string | null = null): boolean {
  return (
    REPLACES_APPROVALS_DB.test(command) ||
    replacesApprovalsDbByName(command) ||
    (mayWrite(command) && !onlyReadsDatabases(command) && !onlyProvenReads(command, cwd))
  )
}
