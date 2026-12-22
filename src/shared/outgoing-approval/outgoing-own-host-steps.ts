// Custom build (own-hosts, review 22.12): a list of bad words can be spelled around (`$X$Y -rf`,
// `/bin/r[m]`), so without a card passes only one plain `ssh <own host> '<one step>'`, the step on a
// short list. Lead 22.12: no database client or migration is on it — a prod database is always a card.
import { SSH_SAFE_VALUE_OPTIONS } from './outgoing-remote-scope'

type Step = { words: string[]; writes: { target: string; append: boolean }[] }

const BARE = /[\w\-./:=@%+,~\u0080-\uffff]/

/** The steps of a shell text, read exactly, or null at anything that expands, globs or reads a file. */
export function readSteps(script: string): Step[] | null {
  const steps: Step[] = []
  let words: string[] = []
  let writes: Step['writes'] = []
  let word: string | null = null
  let i = 0
  const endWord = (): void => {
    if (word !== null) {
      words.push(word)
    }
    word = null
  }
  const readWord = (): string | null => {
    let text = ''
    let quoted = false
    while (i < script.length) {
      const ch = script[i]
      if (ch === "'" || ch === '"') {
        const close = script.indexOf(ch, i + 1)
        const body = close === -1 ? '' : script.slice(i + 1, close)
        if (close === -1 || (ch === '"' && /[$`\\!]/.test(body))) {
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
      endWord()
      steps.push({ words, writes })
      words = []
      writes = []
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
      if (!target) {
        return null
      }
      writes.push({ target, append: redirect.endsWith('>>') })
      continue
    }
    const piece = BARE.test(ch) || ch === "'" || ch === '"' ? readWord() : null
    if (piece === null) {
      return null
    }
    word = (word ?? '') + piece
  }
  endWord()
  steps.push({ words, writes })
  return steps.filter((step) => step.words.length > 0 || step.writes.length > 0)
}

const NAME = /^\w[\w.@-]*$/
const PATH = /^[\w~./@-]+$/

function composeRestart(args: string[]): boolean {
  let a = 0
  while (/^(?:-p|--project-name|--project-directory)$/.test(args[a] ?? '')) {
    a += 2
  }
  return (
    args[a] === 'restart' &&
    args.slice(a + 1).every((arg) => NAME.test(arg) || /^(?:-t|--timeout)$/.test(arg))
  )
}

/** One step from the list: echo/printf appended to a file, sed -i, a compose or systemd restart. */
export function stepAllowed(step: Step): boolean {
  let words = step.words
  if (words[0] === 'sudo') {
    words = words.slice(words[1] === '-n' ? 2 : 1)
  }
  const [head, ...args] = words
  if (head === 'echo' || head === 'printf') {
    return step.writes.length === 1 && step.writes[0].append && PATH.test(step.writes[0].target)
  }
  if (step.writes.length > 0) {
    return false
  }
  switch (head) {
    case 'sed': {
      // Why: only `s/a/b/` with flags g, I or a count; `w`, `W`, `e` or an address can write or run.
      const [script, ...files] = args.filter((arg) => !arg.startsWith('-'))
      return (
        args.some((arg) => arg === '-i' || arg === '--in-place') &&
        args.every((arg) => !arg.startsWith('-') || /^(?:-[iEr]|--in-place)$/.test(arg)) &&
        /^s\/[^/]*\/[^/]*\/[gI\d]*$/.test(script ?? '') &&
        files.length > 0 &&
        files.every((file) => PATH.test(file))
      )
    }
    case 'docker':
      return args[0] === 'compose' && composeRestart(args.slice(1))
    case 'docker-compose':
      return composeRestart(args)
    case 'systemctl':
      return (
        args[0] === 'restart' && args.length > 1 && args.slice(1).every((unit) => NAME.test(unit))
      )
    default:
      return false
  }
}

/** The whole command is one `ssh [options] host '<one listed step>'`: no `;`, `&&`, `|`, heredoc,
 *  `$`, backquote, backslash or glob anywhere; ssh joins its words into the remote command. */
export function isOneListedSshStep(command: string): boolean {
  if (/[$`\\<]/.test(command)) {
    return false
  }
  const local = readSteps(command)
  if (local?.length !== 1 || local[0].words[0] !== 'ssh' || local[0].writes.length > 0) {
    return false
  }
  const words = local[0].words
  let w = 1
  while (words[w]?.startsWith('-')) {
    const letters = words[w].slice(1)
    const valueAt = [...letters].findIndex((letter) => SSH_SAFE_VALUE_OPTIONS.includes(letter))
    w += valueAt !== -1 && valueAt === letters.length - 1 ? 2 : 1
  }
  const remote = words[w] === undefined ? null : readSteps(words.slice(w + 1).join(' '))
  return remote?.length === 1 && stepAllowed(remote[0])
}
