// Custom build (own-hosts, review 22.12): what an ssh call runs on an own host passes only when every
// step is on a short list of tools whose arguments cannot delete or run hidden code. A list of bad words
// can be spelled around (`$X$Y -rf`, `/bin/r[m]`); anything this reader is unsure of keeps the card.
// Lead 22.12: no database client or migration is on the list — a prod database is always a card.
import { SSH_SAFE_VALUE_OPTIONS } from './outgoing-remote-scope'
import { ENV_FILE } from './outgoing-remote-upload'

type Step = { words: string[]; writes: string[] }

const BARE = /[\w\-./:=@%+,~\u0080-\uffff]/
const QUIET = /^\/dev\/(?:null|stdout|stderr)$/

/** The steps of a shell script, read exactly, or null at anything that expands, globs or reads a file. */
export function readSteps(script: string): Step[] | null {
  const steps: Step[] = []
  let words: string[] = []
  let writes: string[] = []
  let word: string | null = null
  const endWord = (): void => {
    if (word !== null) {
      words.push(word)
    }
    word = null
  }
  const endStep = (): void => {
    endWord()
    steps.push({ words, writes })
    words = []
    writes = []
  }
  let i = 0
  const readWord = (): string | null => {
    let text = ''
    let quoted = false
    while (i < script.length) {
      const ch = script[i]
      if (ch === "'") {
        const close = script.indexOf("'", i + 1)
        if (close === -1) {
          return null
        }
        text += script.slice(i + 1, close)
        quoted = true
        i = close + 1
      } else if (ch === '"') {
        const close = script.indexOf('"', i + 1)
        const body = close === -1 ? '' : script.slice(i + 1, close)
        if (close === -1 || /[$`\\!]/.test(body)) {
          return null
        }
        text += body
        quoted = true
        i = close + 1
      } else if (BARE.test(ch)) {
        text += ch
        i++
      } else {
        break
      }
    }
    return text || quoted ? text : null
  }
  while (i < script.length) {
    const ch = script[i]
    const rest = script.slice(i)
    if (ch === ' ' || ch === '\t') {
      endWord()
      i++
      continue
    }
    const separator = /^(?:&&|\|\||\|&|[;|\n]|&(?!>))/.exec(rest)?.[0]
    if (separator) {
      endStep()
      i += separator.length
      continue
    }
    const redirect = /^(?:&>>?|>>?\|?)/.exec(rest)?.[0]
    if (redirect && (word === null || /^\d+$/.test(word))) {
      word = null
      i += redirect.length
      if (redirect === '>' && /^&(?:\d|-)/.test(script.slice(i))) {
        i += 2
        continue
      }
      while (script[i] === ' ' || script[i] === '\t') {
        i++
      }
      const target = readWord()
      if (target === null || target === '') {
        return null
      }
      writes.push(target)
      continue
    }
    const piece = BARE.test(ch) || ch === "'" || ch === '"' ? readWord() : null
    if (piece === null) {
      return null
    }
    word = (word ?? '') + piece
  }
  endStep()
  return steps.filter((step) => step.words.length > 0 || step.writes.length > 0)
}

function isEnvPath(word: string): boolean {
  return !/[$`*?]/.test(word) && ENV_FILE.test(` ${word}`)
}

const flagsOnly = (args: string[]): string[] => args.filter((arg) => !arg.startsWith('-'))

// Why: these only read, print or create; no argument of theirs writes over or deletes a file.
const READS = new Set(
  'cd echo printf cat grep egrep fgrep zgrep head tail ls wc cut tr od id groups whoami pwd uptime df du free stat true false test sleep jq file which nproc readlink realpath basename dirname md5sum sha1sum sha256sum diff cmp comm paste column nl tac rev mkdir touch set'.split(
    ' '
  )
)
const GIT_READS = new Set(
  'log status show diff rev-parse describe fetch blame ls-files shortlog cat-file'.split(' ')
)
const DOCKER_READS = new Set('ps images logs inspect stats version info top port'.split(' '))
const COMPOSE_READS = new Set('ps logs images top version ls'.split(' '))
const COMPOSE_UP_FLAGS = new Set(
  '-d --detach --build --no-build --no-deps --wait --quiet-pull --force-recreate --no-recreate'.split(' ')
)
const NAME = /^[\w][\w.-]*$/
const SYSTEMCTL_READS = new Set(
  'status is-active is-enabled show cat list-units list-timers'.split(' ')
)
function sedAllowed(args: string[]): boolean {
  if (args.some((arg) => /^-[a-zA-Z]*f|^--file/.test(arg))) {
    return false
  }
  if (!args.some((arg) => /^-[a-zA-Z]*i|^--in-place/.test(arg))) {
    return true
  }
  const scriptGiven = args.some((arg) => /^-[a-zA-Z]*e$|^--expression/.test(arg))
  const files = flagsOnly(args).slice(scriptGiven ? 0 : 1)
  return files.length > 0 && files.every(isEnvPath)
}

function gitAllowed(args: string[]): boolean {
  let a = 0
  while (args[a] === '--no-pager' || args[a] === '-C') {
    a += args[a] === '-C' ? 2 : 1
  }
  const sub = args[a]
  const rest = args.slice(a + 1)
  if (rest.some((arg) => /^--(?:output|ext-diff|textconv|open-files)|^-O/.test(arg))) {
    return false
  }
  if (sub === 'remote') {
    return rest.every((arg) => arg === '-v')
  }
  if (sub === 'branch') {
    return rest.every((arg) => ['--show-current', '-a', '-r', '-v', '-vv', '--list'].includes(arg))
  }
  if (sub === 'config') {
    return ['--get', '--list', '-l', '--get-regexp'].includes(rest[0] ?? '')
  }
  return sub !== undefined && GIT_READS.has(sub)
}

function composeAllowed(args: string[]): boolean {
  let a = 0
  // Why not -f: another compose file may define any container, mount or command.
  while (/^(?:-p|--project-name|--env-file)$/.test(args[a] ?? '')) {
    a += 2
  }
  const sub = args[a]
  const rest = args.slice(a + 1)
  if (sub === 'up') {
    return rest.every((arg) => COMPOSE_UP_FLAGS.has(arg) || NAME.test(arg))
  }
  if (sub === 'restart') {
    return rest.every((arg) => NAME.test(arg) || /^(?:-t|--timeout)$/.test(arg))
  }
  return sub !== undefined && COMPOSE_READS.has(sub)
}

function dockerAllowed(args: string[], depth: number): boolean {
  const sub = args[0]
  if (sub === 'compose') {
    return composeAllowed(args.slice(1))
  }
  if (sub !== 'exec') {
    return sub !== undefined && DOCKER_READS.has(sub)
  }
  let a = 1
  while (/^-(?:i|t|it|ti|u|w)$|^--(?:user|workdir|interactive|tty)$/.test(args[a] ?? '')) {
    a += /^(?:-u|-w|--user|--workdir)$/.test(args[a]) ? 2 : 1
  }
  return NAME.test(args[a] ?? '') && stepAllowed(args.slice(a + 1), depth + 1)
}

/** One step's words: a listed tool (after `sudo`/`timeout`) with arguments it reads exactly. */
export function stepAllowed(input: string[], depth = 0): boolean {
  if (depth > 3) {
    return false
  }
  let words = input
  for (;;) {
    if (words[0] === 'sudo') {
      words = words.slice(1)
      while (/^-[nEH]$/.test(words[0] ?? '') || words[0] === '-u') {
        words = words.slice(words[0] === '-u' ? 2 : 1)
      }
    } else if (words[0] === 'timeout' && /^\d+[smh]?$/.test(words[1] ?? '')) {
      words = words.slice(2)
    } else {
      break
    }
  }
  const [head, ...args] = words
  if (head === undefined) {
    return input.length === 0
  }
  if (READS.has(head)) {
    return true
  }
  switch (head) {
    case 'date':
      return !args.some((arg) => /^-[a-zA-Z]*s|^--set/.test(arg))
    case 'sort':
      return !args.some((arg) => /^-[a-zA-Z]*o|^--output/.test(arg))
    case 'uniq':
      return flagsOnly(args).length <= 1
    case 'sed':
      return sedAllowed(args)
    case 'tee':
      return flagsOnly(args).every((file) => isEnvPath(file) || QUIET.test(file))
    case 'cp':
      return (
        args.every((arg) => !arg.startsWith('-') || /^-[pav]+$/.test(arg)) &&
        flagsOnly(args).length === 2 &&
        isEnvPath(flagsOnly(args)[1])
      )
    case 'git':
      return gitAllowed(args)
    case 'docker':
      return dockerAllowed(args, depth)
    case 'docker-compose':
      return composeAllowed(args)
    case 'systemctl':
      return (
        SYSTEMCTL_READS.has(flagsOnly(args)[0] ?? '') ||
        (args[0] === 'restart' && args.length > 1 && args.slice(1).every((unit) => NAME.test(unit)))
      )
    case 'sh':
    case 'bash':
      return args.length === 2 && /^-e?c$/.test(args[0]) && scriptAllowed(args[1], depth + 1)
    default:
      return false
  }
}

/** Every step of the script is allowed and writes only a .env file or /dev/null. */
export function scriptAllowed(script: string, depth = 0): boolean {
  const steps = readSteps(script)
  return (
    steps !== null &&
    steps.every(
      (step) =>
        stepAllowed(step.words, depth) &&
        step.writes.every((target) => isEnvPath(target) || QUIET.test(target))
    )
  )
}

/** The ssh call's remote command (`ssh -p 22 host 'a && b'`) passes the list; ssh joins its words. */
export function sshCallAllowed(call: string): boolean {
  const steps = readSteps(call)
  if (steps === null || steps.length !== 1 || steps[0].words[0] !== 'ssh') {
    return false
  }
  const words = steps[0].words
  let w = 1
  while (words[w]?.startsWith('-')) {
    const letters = words[w].slice(1)
    const valueAt = [...letters].findIndex((letter) => SSH_SAFE_VALUE_OPTIONS.includes(letter))
    w += valueAt !== -1 && valueAt === letters.length - 1 ? 2 : 1
  }
  return (
    words[w] !== undefined &&
    steps[0].writes.every((target) => QUIET.test(target)) &&
    scriptAllowed(words.slice(w + 1).join(' '))
  )
}
