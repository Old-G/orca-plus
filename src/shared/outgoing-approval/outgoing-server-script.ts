// Custom build (GA1/AP4, owner 30.12: «да на все три»): a script run in a working container on a server with a
// flag that says "write for real". Only the flag counts: calls that write in the script's text held 17 reads in 25 days.
import { isProbeContainer } from './outgoing-remote-own-rules'
import { endOfCall, MAX_CALLS, serverPlaces } from './outgoing-remote-scope'
import { contextKeys } from './outgoing-shell-words'

const ENGINE_CALL =
  /(?<![\w.-])(?:docker|podman|nerdctl)(?:-compose)?\s(?:[^\n;|&]{0,400}?\s)?(exec|run)(?=\s)/g
const INTERPRETER = /(?:^|[\s;&|('"/])(?:python[\d.]*|node|tsx|bun)(?=[\s'"\\]|$)/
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
const NOT_RUN = /"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|\bdef\s+\w+\s*\([^)]*\)/g

const TAKES_VALUE =
  /^(?:-[ditqP]*[ewuvpmlhc]|--(?:env|env-file|workdir|user|index|detach-keys|name|network|volume|mount|memory|cpus|entrypoint|label|publish|platform|pull|add-host|hostname))$/

/** The container of an `exec`, the `--name` of a `run` before its image; null when the text hides it. */
function containerOf(options: string, verb: string): string | null {
  const words = options.match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? []
  const plain = (word = ''): string | null => /^["']?([\w.-]+)["']?$/.exec(word)?.[1] ?? null
  for (let i = 0; i < words.length; i++) {
    if (!words[i].startsWith('-')) {
      return verb === 'exec' ? plain(words[i]) : null
    }
    if (verb === 'run' && /^--name(?:=|$)/.test(words[i])) {
      return plain(words[i].slice('--name='.length) || words[i + 1])
    }
    i += TAKES_VALUE.test(words[i]) ? 1 : 0
  }
  return null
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
    WRITE_ARGUMENT.test(own.replace(NOT_RUN, '')) ||
    [...own.matchAll(PASSED_ENV)].some(([, name]) =>
      [...before.matchAll(new RegExp(String.raw`(?<![\w$])${name}=\S*`, 'g'))].some(([set]) =>
        WRITE_ENV.test(set)
      )
    )
  )
}

// What may stand before the engine at the start of a shell's step; each word is read one way, so it stays linear.
const STEP_START =
  /(?:^|[\n;&|(])[ \t]*(?:(?:do|then|else|if|while|until|!|\{|time|nohup|exec|command|env(?:[ \t]+-\w+)*|sudo(?:[ \t]+-u[ \t]+[\w.-]+|[ \t]+-(?!u[ \t])\S+)*|nice(?:[ \t]+-n[ \t]*\d+)?|timeout(?:[ \t]+-\S+(?:[ \t]+[A-Z]+)?)*(?:[ \t]+[\d.]+[smhd]?){1,2}|xargs(?:[ \t]+-\S+)*|[A-Za-z_]\w*=\S*)[ \t]+)*(?:[\w./]*\/)?$/

export function runsWritingScript(shell: string): boolean {
  const found = [...shell.matchAll(ENGINE_CALL)]
  if (found.length === 0 || !INTERPRETER.test(shell)) {
    return false
  }
  const keys = contextKeys(shell)
  const onServer = serverPlaces(shell, keys)
  const inDocument = (at: number): boolean => (keys[at] ?? '').includes('<')
  const calls = found.filter(
    ({ index }) =>
      onServer(index) &&
      // Why: a script's own notes quote the call that runs it; a shell runs what starts a step.
      (!inDocument(index) || STEP_START.test(shell.slice(Math.max(0, index - 200), index)))
  )
  if (calls.length > MAX_CALLS) {
    return saysWrite(shell, shell)
  }
  const working = calls.flatMap(({ index, 0: head, 1: verb }) => {
    const call = shell.slice(index, endOfCall(shell, keys, index))
    const name = containerOf(call.slice(head.length), verb)
    return INTERPRETER.test(call) && !(name && isProbeContainer(name)) ? [{ call, index }] : []
  })
  if (working.some(({ call, index }) => saysWrite(call, shell.slice(0, index)))) {
    return true
  }
  // What a heredoc or a file feeds it stands apart from the call.
  return (
    working.some(({ call }) => !CLEANS_TESTS.test(call)) &&
    WRITE_ARGUMENT.test(
      [...shell]
        .map((ch, at) => (ch === '\n' || inDocument(at) ? ch : ' '))
        .join('')
        .replace(NOT_RUN, '')
    )
  )
}
