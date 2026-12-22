// Custom build (approve-short-list, lead 22.12): a write to the database that keeps the owner's own answers;
// it could approve anything.
import { writesSql } from './outgoing-remote-write'
import { runsUnseenSql } from './outgoing-shell-remote'

export const APPROVALS_DB = /orca-plus-pulse\.db/
const OPENS_DATABASE = /\bsqlite3[ \t][^\n;|&]*|\bconnect\([^\n]*/g
const READ_ONLY = /mode=ro\b|immutable=1|-readonly\b/
const REPLACES_APPROVALS_DB =
  /(?:\b(?:cp|mv|ln|rm|dd|rsync|truncate)\s|>)[^\n;|&]*orca-plus-pulse\.db['"]?\s*(?:$|[\n;|&)])/

/** The database's path sits in a variable, and that variable is what a copy or a redirect writes. */
function replacesApprovalsDbByName(command: string): boolean {
  const name = /(\w+)=["']?[^\n"';]*orca-plus-pulse\.db/.exec(command)?.[1]
  return (
    !!name &&
    new RegExp(
      String.raw`(?:\b(?:cp|mv|ln|rm|dd|rsync|truncate)\s|>)[^\n;|&]*\$\{?${name}\}?["']?\s*(?:$|[\n;|&)])`
    ).test(command)
  )
}

/** Why each call (review 22.12): one read-only label excused the next call, which wrote. */
function onlyReadsDatabases(command: string): boolean {
  const calls = command.match(OPENS_DATABASE) ?? []
  return calls.length > 0 && calls.every((call) => READ_ONLY.test(call))
}

export function writesApprovalsDb(command: string): boolean {
  return (
    REPLACES_APPROVALS_DB.test(command) ||
    replacesApprovalsDbByName(command) ||
    ((writesSql(command) || runsUnseenSql(command)) && !onlyReadsDatabases(command))
  )
}
