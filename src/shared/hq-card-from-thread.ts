// Custom build (hq-card-from-thread, 26.12): what a chat gets of a card whose Slack thread was read at the
// send. Each message has one source: Slack's words now, or the saved ones when Slack gave none. The two
// were once put side by side, and a corrected request went out together with the old one.
import { hqDmParts } from './hq-dm-burst-parts'
import type { HqIntake } from './hq-slack-intake'

export type HqIntakeThread = {
  /** «Name: text» per message, oldest first; the owner is «You», a bot «Bot». */
  lines: string[]
  /** Every link said in the thread, first seen first. */
  links: string[]
  /** The card's own messages the lines hold, whole. */
  read: string[]
}

export const HQ_EARLIER_COPY =
  'An earlier copy of these messages, kept because one came back without words; where they differ, the text above is right:'

/** Text, links and tasks of the card from the thread, and from the card only for what the thread lacks. */
export function hqCardFromThread(card: HqIntake, thread: HqIntakeThread | null): HqIntake {
  if (!thread?.lines.length) {
    return card
  }
  const read = new Set(thread.read)
  const links = [...thread.links]
  const saved: string[] = []
  const mixed: string[] = []
  for (const part of hqDmParts(card)) {
    const ids = [part.ts, ...(part.more ?? [])]
    const got = ids.filter((ts) => read.has(ts)).length
    if (got === ids.length || !(part.text.trim() || part.links.length || part.files.length)) {
      continue
    }
    if (got > 0) {
      // Why no links: nobody can tell whose they are; the copy still shows them where they were said.
      mixed.push(part.text)
      continue
    }
    links.push(...part.links)
    saved.push(
      `${part.author}: ${part.text}`,
      `(${part.permalink ?? `slack:${part.channel}:${part.ts}`})`
    )
  }
  const { ownerTasks, ...rest } = card
  return {
    ...rest,
    // The tasks were read from the first message as saved.
    ...(ownerTasks && !read.has(card.ts) ? { ownerTasks } : {}),
    text: [
      thread.lines.join('\n'),
      ...(saved.length
        ? [`The messages the thread did not give, whole:\n${saved.join('\n')}`]
        : []),
      ...(mixed.length ? [`${HQ_EARLIER_COPY}\n${mixed.join('\n')}`] : [])
    ].join('\n\n'),
    wholeThread: true,
    links: [...new Set(links)]
  }
}
