// A send carries its Slack thread whole, so the chat may get a reply before a poll puts it on the card.
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqThreadLine } from './hq-intake-thread'

const KEPT = 200

function put<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  for (const old of [...map.keys()].slice(0, Math.max(0, map.size - KEPT))) {
    map.delete(old)
  }
}

const flat = (words: string) => words.replace(/\s+/g, ' ').trim()

/** The thread's messages a prompt carries whole; each line of the prompt stands for one message. */
function carried(prompt: string, thread: readonly HqThreadLine[]): HqThreadLine[] {
  const lines = prompt.split('\n')
  let from = 0
  return thread.flatMap((one) => {
    const at = lines.indexOf(one.line, from)
    if (at === -1) {
      return []
    }
    from = at + 1
    return [one]
  })
}

export function threadWordsSent() {
  const threads = new Map<string, readonly HqThreadLine[]>()
  const prompts = new Map<string, HqThreadLine[]>()
  const sent = new Map<string, HqThreadLine[]>()
  const place = (channel: string, root: string) => `${channel}|${root}`
  return {
    read: (channel: string, root: string, lines: readonly HqThreadLine[]): void =>
      put(threads, place(channel, root), lines),
    /** The prompt about to go for the pressed card. */
    going(id: string, card: HqIntake, prompt: string): void {
      const thread = card.threadTs ? threads.get(place(card.channel, card.threadTs)) : undefined
      put(prompts, id, thread ? carried(prompt, thread) : [])
    },
    /** Why none for a recovered send: its draft waited in a queue, where the owner could edit it. */
    accepted(id: string, rows: readonly string[], recovered: boolean): void {
      const heard = recovered ? [] : (prompts.get(id) ?? [])
      prompts.delete(id)
      rows.forEach((row) => put(sent, row, heard))
    },
    /** The sent card with what its row took next that the chat got all the same, word for word. */
    withHeard(id: string, card: HqIntake, live: HqIntake | null): HqIntake {
      const heard = sent.get(id)
      if (
        !heard?.length ||
        live?.channel !== card.channel ||
        live.threadTs !== card.threadTs ||
        !live.text.startsWith(`${card.text}\n`) ||
        // Why: the thread names no files, so the chat has not got one, whoever of them sent it.
        live.files.some((file) => !card.files.includes(file))
      ) {
        return card
      }
      const had = [card.ts, ...(card.more ?? [])]
      const rest = live.text.slice(card.text.length + 1).split('\n')
      const more: string[] = []
      let used = 0
      for (const ts of [live.ts, ...(live.more ?? [])].filter((one) => !had.includes(one))) {
        const words = heard.find((one) => one.ts === ts)?.words
        const length = rest
          .slice(used)
          .findIndex((_, at) => flat(rest.slice(used, used + at + 1).join('\n')) === words)
        if (words === undefined || length === -1) {
          break
        }
        used += length + 1
        more.push(ts)
      }
      return more.length
        ? {
            ...card,
            more: [...(card.more ?? []), ...more],
            text: [card.text, ...rest.slice(0, used)].join('\n')
          }
        : card
    },
    forget: (id: string): void => void sent.delete(id)
  }
}
