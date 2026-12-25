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

/** The thread's messages a prompt carries whole; each line of the prompt stands for one message. */
function idsIn(prompt: string, thread: readonly HqThreadLine[]): string[] {
  const lines = prompt.split('\n')
  let from = 0
  return thread.flatMap(({ ts, line }) => {
    const at = lines.indexOf(line, from)
    if (at === -1) {
      return []
    }
    from = at + 1
    return [ts]
  })
}

export function threadWordsSent() {
  const threads = new Map<string, readonly HqThreadLine[]>()
  const prompts = new Map<string, string[]>()
  const sent = new Map<string, string[]>()
  const place = (channel: string, root: string) => `${channel}|${root}`
  return {
    read: (channel: string, root: string, lines: readonly HqThreadLine[]): void =>
      put(threads, place(channel, root), lines),
    /** The prompt about to go for the pressed card. */
    going(id: string, card: HqIntake, prompt: string): void {
      const thread = card.threadTs ? threads.get(place(card.channel, card.threadTs)) : undefined
      put(prompts, id, thread ? idsIn(prompt, thread) : [])
    },
    /** Why none for a recovered send: its draft waited in a queue, where the owner could edit it. */
    accepted(id: string, rows: readonly string[], recovered: boolean): void {
      const ids = recovered ? [] : (prompts.get(id) ?? [])
      prompts.delete(id)
      rows.forEach((row) => put(sent, row, ids))
    },
    /** The sent card with the messages its row took since that the chat got all the same. */
    withHeard(id: string, card: HqIntake, live: HqIntake | null): HqIntake {
      const had = [card.ts, ...(card.more ?? [])]
      const heard = sent.get(id) ?? []
      const more =
        live?.channel === card.channel && live.threadTs === card.threadTs
          ? [live.ts, ...(live.more ?? [])].filter((ts) => heard.includes(ts) && !had.includes(ts))
          : []
      return more.length ? { ...card, more: [...(card.more ?? []), ...more] } : card
    },
    forget: (id: string): void => void sent.delete(id)
  }
}
