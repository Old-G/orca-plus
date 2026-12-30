// Custom build (GA1/AP4, owner 30.12: «да на все три»): a script run in a working container on a server with a
// flag that says "write for real". Only the flag counts: calls that write in the script's text held 17 reads in 25 days.
import { isProbeContainer } from './outgoing-remote-own-rules'
import { endOfCall, MAX_CALLS, serverPlaces } from './outgoing-remote-scope'
import { contextKeys } from './outgoing-shell-words'

// Why the verb is optional: long options or a quoted `&` stop the scan, which proves no absence of one;
// VERB_HEAD then looks through the whole call, whose end is found by its quotes.
const ENGINE_CALL =
  /(?<![\w.-])(?:docker|podman|nerdctl)(?:-compose)?\s(?:(?:[^\n;|&]{0,400}?\s)?(exec|run)(?=\s))?/g
const VERB_HEAD = /^[\s\S]*?\s(?:exec|run)(?=\s)/
// An option before the verb that names another machine, however its value is spelled.
const ENGINE_ELSEWHERE = /\s(?:-H|-c|-r|--host|--context|--connection|--url|--remote)/
const ENGINE_BY_ENV = /\bCONTAINER_(?:HOST|CONNECTION)=/
const INTERPRETER =
  /(?:^|[\s;&|('"/])(?:(?:python[\d.]*|node|tsx|bun)|[\w./-]*\.(?:py|[cm]?[jt]s))(?=[\s'"\\]|$)/
const SHELL = /(?:^|[\s;&|('"/])(?:ba|da|z)?sh(?=[\s'"\\]|$)/
// The test tasks' own clean-up undoes only what a test made.
const CLEANS_TESTS =
  /(?:^|[\s;&|('"/])(?:python[\d.]*|node|tsx|bun)\s(?:-\S+\s+)*[\w./-]*\be2e_cleanup(?:\.\w+)?(?![\w-])/

// Why a value from a variable counts: the text does not say it is a dry run.
const WRITE_ENV =
  /(?<![\w$-])(?:-[a-zA-Z]*e)?["']?(?:APPLY=\\?["']?(?:1|true|yes|\$)|DRY(?:_RUN)?=\\?["']?(?:0|false|no|\$)|MODE=\\?["']?(?:add|remove))(?!\w*-)/i
const WRITE_OPTION = /(?<![\w-])--apply(?![\w-])/
const PASSED_ENV =
  /(?<![\w-])(?:-[a-zA-Z]*e[=\s]?|--env[=\s])\s*["']?(APPLY|DRY|DRY_RUN|MODE)["']?(?=\s)/g
const WRITE_ARGUMENT = /(?<![\w.])dry(?:_run)?\s*=\s*False\b/
// Why no quote before the `#`: inside a string it starts no comment.
const COMMENT = /^([^'"#\n]*)#[^\n]*/gm
const NOT_RUN = /"""[\s\S]*?"""|'''[\s\S]*?'''|\bdef\s+\w+\s*\([^)]*\)/g
const codeOf = (text: string): string => text.replace(NOT_RUN, '').replace(COMMENT, '$1')

const TAKES_VALUE = /^(?:-[dit]*[ewu]|--(?:env|env-file|workdir|user|detach-keys))$/

// The word goes on past its closing quote (`'a'\''b'`, `'a'$X'b'`), unless that only closes an outer quote.
const JOINED = /^['"](?!["']?(?:[\s;&|()<>]|$))/

/** The engine call here; to the end of the text where quotes leave its own end unsure. */
function callAt(shell: string, keys: string[], at: number): string {
  const end = endOfCall(shell, keys, at)
  const call = shell.slice(at, end)
  const unsure =
    [/\\"/g, /\\'/g].some((quote) => (call.match(quote)?.length ?? 0) % 2 === 1) ||
    JOINED.test(shell.slice(end - 1))
  return unsure ? shell.slice(at) : call
}

/** Only `exec` names a container that surely is the one listed: a `run` or a compose service may be any. */
function runsInProbe(head: string, options: string): boolean {
  if (/compose|\srun$/.test(head)) {
    return false
  }
  const words = options.match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? []
  let i = 0
  while (words[i]?.startsWith('-')) {
    i += TAKES_VALUE.test(words[i]) ? 2 : 1
  }
  const name = /^["']?([\w.-]+)["']?$/.exec(words[i] ?? '')?.[1]
  return name !== undefined && isProbeContainer(name)
}

/** The call's own text with a flag to write, the clean-up of tests aside. */
function saysWrite(call: string, before: string): boolean {
  const steps = call.split(/(?<=[\n;&|])/)
  const runs = steps.filter((step) => INTERPRETER.test(step))
  if (runs.every((step) => CLEANS_TESTS.test(step))) {
    return false
  }
  const own = steps.filter((step) => !CLEANS_TESTS.test(step)).join('')
  return (
    WRITE_ENV.test(own) ||
    WRITE_OPTION.test(own.slice(own.search(INTERPRETER))) ||
    WRITE_ARGUMENT.test(codeOf(own)) ||
    [...own.matchAll(PASSED_ENV)].some(([, name]) =>
      [...before.matchAll(new RegExp(String.raw`(?<![\w$])${name}=\S*`, 'g'))].some(([set]) =>
        WRITE_ENV.test(set)
      )
    )
  )
}

/**
 * Whether the text here is data a script reads, not steps a shell runs: a script's own notes quote the call
 * that starts it. Everything else counts as run, so no wrapper before the engine hides it.
 */
function isScriptData(shell: string, keys: string[], at: number): boolean {
  const opened = /(?:^|,)<'?(\d+)(?=,|$)/.exec(keys[at] ?? '')
  if (!opened) {
    return false
  }
  const start = shell.lastIndexOf('\n', Number(opened[1])) + 1
  const line = shell.slice(start, shell.indexOf('\n', start))
  // A fed file has no caller on its own line, so the command around the heredocs says who reads it.
  const reader = line.startsWith(': <<')
    ? [...shell].filter((_ch, i) => !(keys[i] ?? '').includes('<')).join('')
    : line
  const steps = reader.split(/[\n;]|&&/).filter((step) => /\bssh\b/.test(step))
  return [reader, ...steps].every((step) => INTERPRETER.test(step) && !SHELL.test(step))
}

export function runsWritingScript(shell: string): boolean {
  const found = [...shell.matchAll(ENGINE_CALL)]
  if (found.length === 0 || !INTERPRETER.test(shell)) {
    return false
  }
  if (found.length > MAX_CALLS) {
    return saysWrite(shell, shell)
  }
  const keys = contextKeys(shell)
  const onServer = serverPlaces(shell, keys)
  const working = found.flatMap(({ index, 0: scanned, 1: verb }) => {
    const call = callAt(shell, keys, index)
    const head = verb ? scanned : VERB_HEAD.exec(call)?.[0]
    if (
      !head ||
      !(onServer(index) || ENGINE_ELSEWHERE.test(head) || ENGINE_BY_ENV.test(shell)) ||
      isScriptData(shell, keys, index)
    ) {
      return []
    }
    return INTERPRETER.test(call) && !runsInProbe(head, call.slice(head.length))
      ? [{ call, index }]
      : []
  })
  if (working.some(({ call, index }) => saysWrite(call, shell.slice(0, index)))) {
    return true
  }
  // What a heredoc or a file feeds it stands apart from the call.
  return (
    working.some(({ call }) => !CLEANS_TESTS.test(call)) &&
    WRITE_ARGUMENT.test(
      codeOf(
        [...shell]
          .map((ch, i) => (ch === '\n' || (keys[i] ?? '').includes('<') ? ch : ' '))
          .join('')
      )
    )
  )
}
