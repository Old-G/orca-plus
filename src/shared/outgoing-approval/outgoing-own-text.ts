// Custom build (GC2, 31.12): what a step may count as its own. A reason to hold a command is looked for in all of
// it; an excuse (the folder it moved to, a host on the list, a read-only label, a search) covers only the steps
// that stand in the same text as the excuse, or in a text opened inside it.
import { keysOf } from './outgoing-shell-words'

const heredocOf = (key: string | undefined): string =>
  key?.includes('<') ? (key.split(',').find((open) => open[0] === '<') ?? '') : ''

/** Whether what stands at `at` runs in the shell of `from`, or in a quote or parentheses opened there. */
export function isWithin(keys: string[], at: number, from: number): boolean {
  const outer = keys[from] ?? ''
  return outer === '' || keys[at] === outer || !!keys[at]?.startsWith(`${outer},`)
}

/** The command's own text without its heredocs, then each heredoc's text alone. */
export function textsApart(command: string): { own: string; heredocs: string[] } {
  if (!command.includes('<<')) {
    return { own: command, heredocs: [] }
  }
  const keys = keysOf(command)
  const texts = new Map<string, string[]>([['', []]])
  for (let from = 0, to = 0; from < command.length; from = to) {
    while (to < command.length && keys[to] === keys[from]) {
      to++
    }
    const name = heredocOf(keys[from])
    const text = texts.get(name) ?? []
    text.push(command.slice(from, to))
    texts.set(name, text)
  }
  const [own, ...heredocs] = [...texts.values()].map((parts) => parts.join(''))
  return { own, heredocs }
}

let last: { command: string; seen: Map<string, string> } | null = null

/** The command as the step at `at` sees it: every heredoc but its own is blank, the places stay the same. */
export function seenFrom(command: string, at: number): string {
  if (!command.includes('<<')) {
    return command
  }
  const keys = keysOf(command)
  const own = heredocOf(keys[at])
  if (last?.command !== command) {
    last = { command, seen: new Map() }
  }
  const seen =
    last.seen.get(own) ??
    command
      .split('')
      .map((ch, i) => (ch === '\n' || ['', own].includes(heredocOf(keys[i])) ? ch : ' '))
      .join('')
  last.seen.set(own, seen)
  return seen
}
