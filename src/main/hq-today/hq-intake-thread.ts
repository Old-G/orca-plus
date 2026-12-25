// Custom build (hq-intake-thread, owner 03.11): «To work» on a Slack thread hands the chat the thread
// whole — the request in its root, the owner's own lines, a bot's reply with the task it opened — and
// every link said there. A card used to carry the person's last five lines and the newest reply's
// link; the chat got «I'm only glad)» and no ClickUp task.
import type { HqSlackLedgerMessage } from './hq-slack-ledger-reader'

export type HqIntakeThread = {
  /** «Name: text» per message, oldest first; the owner is «You», a bot «Bot». */
  lines: string[]
  /** Every link said in the thread, first seen first. */
  links: string[]
}

/** `line` as the thread shows it, `words` without the name. */
export type HqThreadLine = { ts: string; line: string; words: string }

const MAX_LINES = 40
const LINE_MAX = 800
const URL = /https?:\/\/[^\s<>()"']+/g

export async function hqIntakeThreadOf(
  messages: readonly HqSlackLedgerMessage[],
  owner: string,
  name: (userId: string) => Promise<string>,
  /** The card's own messages: they stay whole however long the thread is. */
  own: readonly string[] = [],
  /** Told each message whose words stay whole in the lines, oldest first. */
  kept?: (messages: HqThreadLine[]) => void
): Promise<HqIntakeThread> {
  const lines: { ts: string; words: string; said: string; own: boolean; cut: boolean }[] = []
  const links = new Set<string>()
  for (const message of messages) {
    const typed = message.text.trim()
    const said = (typed || (message.voice ?? '')).replace(/\s+/g, ' ').trim()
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
    const cut = typed !== '' && !mine && said.length > LINE_MAX
    lines.push({
      ts: message.ts,
      words: said,
      said: `${who}: ${cut ? `${said.slice(0, LINE_MAX - 1)}…` : said}`,
      own: mine,
      cut
    })
  }
  // Why the root stays: it is the request; the middle of a long talk is what goes.
  const from = lines.length > MAX_LINES ? lines.length - (MAX_LINES - 1) : 0
  const stay = (at: number) => at === 0 || at >= from || lines[at].own
  kept?.(
    lines.flatMap(({ ts, words, said, cut }, at) =>
      stay(at) && !cut ? [{ ts, line: said, words }] : []
    )
  )
  const shown = lines.flatMap((line, at) => {
    const stays = stay(at)
    const gap = !stays && (at === 1 || lines[at - 1].own)
    return stays ? [line.said] : gap ? ['…'] : []
  })
  return { lines: shown, links: [...links] }
}
