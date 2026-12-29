// Custom build (hq-intake-thread, owner 03.11): «To work» on a Slack thread hands the chat the thread
// whole — the request in its root, the owner's own lines, a bot's reply with the task it opened — and
// every link said there. A card used to carry the person's last five lines and the newest reply's
// link; the chat got «I'm only glad)» and no ClickUp task.
import { hqCardFromThread, type HqIntakeThread } from '../../shared/hq-card-from-thread'
import { hqThreadMessageIds } from '../../shared/hq-dm-burst-parts'
import { hqIntakeHasNoSlackMessage, type HqIntake } from '../../shared/hq-slack-intake'
import type { HqSlackLedgerMessage } from './hq-slack-ledger-reader'

const MAX_LINES = 40
const LINE_MAX = 800
const URL = /https?:\/\/[^\s<>()"']+/g

export async function hqIntakeThreadOf(
  messages: readonly HqSlackLedgerMessage[],
  owner: string,
  name: (userId: string) => Promise<string>,
  /** The card's own messages: they stay whole however long the thread is. */
  own: readonly string[] = []
): Promise<HqIntakeThread> {
  const lines: { said: string; own: boolean }[] = []
  const links = new Set<string>()
  const read: string[] = []
  for (const message of messages) {
    const words = [message.text.trim(), message.voice ?? ''].filter(Boolean).join('\n').trim()
    const said = words.replace(/\s+/g, ' ')
    if (!said) {
      continue
    }
    for (const url of said.match(URL) ?? []) {
      links.add(url.replace(/[.,;:!?]+$/, ''))
    }
    const who =
      message.user === owner
        ? 'You'
        : message.bot || !message.user
          ? 'Bot'
          : await name(message.user).catch(() => 'Someone')
    // Why a voice line whole: the chat cannot open the thread and hear the rest.
    const mine = own.includes(message.ts)
    if (mine) {
      // Why not an unheard clip: the card may have saved its words earlier.
      if (message.voice !== '') {
        read.push(message.ts)
      }
      // Why indented: code keeps its lines, and none of them can pass for another person's.
      lines.push({ said: `${who}: ${words.replace(/\r?\n/g, '\n  ')}`, own: true })
      continue
    }
    const cut = !message.voice && said.length > LINE_MAX
    lines.push({ said: `${who}: ${cut ? `${said.slice(0, LINE_MAX - 1)}…` : said}`, own: false })
  }
  // Why the root stays: it is the request; the middle of a long talk is what goes.
  const from = lines.length > MAX_LINES ? lines.length - (MAX_LINES - 1) : 0
  const kept = lines.flatMap((line, at) => {
    const stays = at === 0 || at >= from || line.own
    const gap = !stays && (at === 1 || lines[at - 1].own)
    return stays ? [line.said] : gap ? ['…'] : []
  })
  return { lines: kept, links: [...links], read }
}

/** Slack answers in about a second; past this the card's own words go. */
const THREAD_WAIT_MS = 8000

/** The card as a chat gets it: its thread whole, or its own words when Slack cannot be read. */
export async function withWholeThread(
  card: HqIntake,
  read: (
    channel: string,
    threadTs: string,
    own: readonly string[]
  ) => Promise<HqIntakeThread | null>
): Promise<HqIntake> {
  if (card.conversationId || !card.threadTs || hqIntakeHasNoSlackMessage(card)) {
    return card
  }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), THREAD_WAIT_MS)
  })
  const thread = await Promise.race([
    read(card.channel, card.threadTs, hqThreadMessageIds(card)).catch(() => null),
    late
  ])
  clearTimeout(timer)
  return hqCardFromThread(card, thread)
}
