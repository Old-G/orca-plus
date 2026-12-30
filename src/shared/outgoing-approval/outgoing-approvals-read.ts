// Custom build (GA1, owner 30.12: «да на все три»): sqlite3 calls proven to only read. `mode=ro` often stands in
// a variable and the SQL in a file, and neither shows in the call itself. Only a call read whole counts, any
// other shape keeps the card. Answer a finding by a shorter list, never by reading more shell.
import { readFileAt } from './outgoing-fed-script'
import { COMPOUND, contextKeys, reboundElsewhere } from './outgoing-shell-words'

// Text the shell hands on as typed: no variable, no command inside.
const VISIBLE = String.raw`(?:"(?:[^"\\$\x60]|\\["\\$\x60]|\$(?![\w({!@*#?$-]))*"|'[^']*')`
const FLAG = String.raw`-{1,2}(?:header|noheader|line|json|csv|column|box|table|markdown|list|tabs|html|quote|readonly|batch|bail|safe)`
const CALL = new RegExp(
  String.raw`(?<=^|[\n;&|(]|\b(?:do|then|else|time)[ \t])[ \t]*(?:rtk[ \t]+(?:bypass|proxy)[ \t]+)?(?:timeout[ \t]+\d+[ \t]+)?(?:/usr/bin/)?sqlite3` +
    String.raw`((?:[ \t]+(?:${FLAG}(?=[ \t])|-(?:separator|cmd)[ \t]+${VISIBLE}))*)[ \t]+(?:"([^"\x60\\]*)"|'([^'$]*)')((?:[ \t]+${VISIBLE})*)` +
    String.raw`(?:[ \t]*<[ \t]*("[^"\n]+"|[^\s"'\x60\\;&|()<>]+))?((?:[ \t]*(?:2>&1|[12]?>>?[ \t]*(?:"[^"\x60(\n]+"|[^\s"'\x60\\;&|()<>]+)))*)[ \t]*(?=$|[\n;|)]|&(?!>))`,
  'g'
)
const MAX_CALLS = 50
const ASSIGNED =
  /(?<=^|(?<!&&|\|)[ \t]*[\n;])[ \t]*([A-Za-z_]\w*)=(?:"([^"\\\x60\n]*)"|'([^'$\n]*)'|([^\s"'\\\x60;&|()<>]+))[ \t]*(?=$|[\n;]|&&)/g
const READ_ONLY_DB =
  /^file:(?:\$(?:HOME|PWD)(?=\/)|\$\{(?:HOME|PWD)\}(?=\/))?[^?#$"]+\?mode=ro(?:&immutable=1)?$/
// Why these with `mode=ro` (GA1): it covers the main database alone; each of them opens or writes another.
const REACHES_OUT = /\b(?:attach|vacuum|load_extension|writefile|edit|fts3_tokenizer)\b/i
const DOT_READS =
  /^\.(?:tables|schema|indexes|indices|databases|timeout|mode|headers?|width|nullvalue|separator|bail|print)(?![^\s])[^|]*$/

/** SQL and dot commands that change nothing outside the read-only database they run in. */
function onlyReads(sql: string): boolean {
  return (
    !REACHES_OUT.test(sql) &&
    sql.split('\n').every((line) => !/^\s*\./.test(line) || DOT_READS.test(line.trim()))
  )
}

const unquoted = (text: string): string => text.replace(/^(["'])([\s\S]*)\1$/, '$2')

/** This shell runs the text at `at`: it is in no quote, heredoc or backquote but a `$(…)`'s own. */
function runsHere(command: string, key: string): boolean {
  const opens = key ? key.split(',') : []
  return opens.every((open, i) => {
    const quoted = open[0] === '"' && opens[i + 1]?.[0] === '('
    return (
      quoted ||
      (open[0] === '(' && (opens[i - 1]?.[0] !== '"' || command[Number(open.slice(1)) - 1] === '$'))
    )
  })
}

// Why: a step before the call may write the file, and what is on the disk now is then not what runs.
function onlyTalks(before: string): boolean {
  const steps = before
    .replace(/"(?:[^"$\x60]|\$(?!\())*"|'[^']*'/g, '""')
    .replace(/2>&1|[12]?>>?[ \t]*\/dev\/null(?![\w/])/g, '')
  return !/[<>\x60]/.test(steps) && steps.split(/[\n;&|()]/).every((step) => TALKS.test(step))
}
// Why: a later step of a loop, or one beside a call in the background, may write the file first too.
function runsOnce(command: string, call: RegExpMatchArray): boolean {
  const end = (call.index ?? 0) + call[0].length
  const before = command.slice(0, call.index)
  const count = (word: RegExp): number => (before.match(word) ?? []).length
  return (
    !/^&(?!&)/.test(command.slice(end)) &&
    count(/(?<![\w-])do(?![\w-])/g) <= count(/(?<![\w-])done(?![\w-])/g)
  )
}

// Why: a `cd` in a subshell or a pipe moves nobody, so a relative path counts after one leading `cd` alone.
function standsWhereRead(before: string, file: string): boolean {
  return (
    !/^["']~/.test(file) &&
    // Why: `..` after a symlink is another folder to the shell than to whoever checks the file.
    !`${before}${file}`.includes('..') &&
    (/^["']?(?:[/~]|\$(?!\{?PWD))/.test(file) ||
      !/\b(?:cd|pushd|popd)\b/.test(
        before.replace(/^\s*cd[ \t]+(?!["']~)[^\n;&|()<>]+(?:;|&&|\n)/, '')
      ))
  )
}

const TALKS =
  /^[\s"$]*(?:(?:do|then)\s+)*(?:(?:(?:rtk\s+(?:bypass|proxy)\s+)?(?:\/usr\/bin\/)?(?:cd|echo|true|date|pwd|cat|head|tail|cut|wc|ls|grep)|for\s+\w+\s+in|done)(?=[\s"]|$)|\w+=\S*[\s"]*$|$)/

const SEARCH = new RegExp(
  String.raw`\b[ef]?grep(?:[ \t]+-\w+)*[ \t]+${VISIBLE}|(?<=^|[\n;&|])[ \t]*ls(?:[ \t]+-\w+)*[ \t][^\n;&|\x60()<>]*`,
  'g'
)

/** The command without its proven reads and the names of read-only databases; null when it has none. */
export function withoutProvenReads(command: string, cwd: string | null): string | null {
  const calls = [...command.matchAll(CALL)]
  if (calls.length === 0 || calls.length > MAX_CALLS || /\b(?:HOME|PWD)=/.test(command)) {
    return null
  }
  const keys = contextKeys(command)
  const values = new Map<string, { value: string; at: number; end: number }>()
  for (const match of command.matchAll(ASSIGNED)) {
    const value = match[2] ?? match[3] ?? match[4]
    const at = match.index + match[0].indexOf(match[1])
    if (
      /^[^?#]+\?mode=ro(?:&immutable=1)?$/.test(value) &&
      keys[at] === '' &&
      // What runs before it is plain, so it surely is set when the call comes.
      !COMPOUND.test(command.slice(0, at)) &&
      !values.has(match[1]) &&
      !reboundElsewhere(command, match[1])
    ) {
      values.set(match[1], { value, at, end: match.index + match[0].length })
    }
  }
  const cuts = [...values.values()].map(({ at, end }) => ({ at, end }))
  for (const call of calls) {
    const [all, flags, quoted, plain, sql, file, outputs] = call
    const at = call.index + all.indexOf('sqlite3')
    // Why the name alone: left unset, it opens an empty database, while a path with its end missing is writable.
    const database = (quoted ?? plain).replace(
      /^(file:)?\$(?:(\w+)|\{(\w+)\})$/,
      (text, scheme, a, b) => {
        const known = values.get(a ?? b)
        return known && known.at < at ? (scheme ?? '') + known.value : text
      }
    )
    const texts = `${flags} ${sql}`.match(new RegExp(VISIBLE, 'g')) ?? []
    const before = command.slice(0, call.index)
    const body =
      file &&
      runsOnce(command, call) &&
      standsWhereRead(before, file) &&
      onlyTalks(cutOut(before, cuts))
        ? readFileAt(command, unquoted(file), command.indexOf('<', at), cwd)
        : null
    if (
      runsHere(command, keys[at]) &&
      READ_ONLY_DB.test(database) &&
      (sql.trim() !== '' || !!file) &&
      (!file || (body !== null && onlyReads(body))) &&
      texts.every((text) => !/^["']\s*-/.test(text) && onlyReads(unquoted(text)))
    ) {
      // Why its output stays: it may land in the file a later call reads.
      cuts.push({ at: call.index, end: call.index + all.trimEnd().length - outputs.length })
    }
  }
  return cuts.length > values.size ? cutOut(command, cuts).replace(SEARCH, ' true ') : null
}

function cutOut(text: string, cuts: { at: number; end: number }[]): string {
  let out = ''
  let from = 0
  for (const { at, end } of cuts.toSorted((a, b) => a.at - b.at)) {
    if (at >= from && end <= text.length) {
      out += `${text.slice(from, at)} true `
      from = end
    }
  }
  return out + text.slice(from)
}
