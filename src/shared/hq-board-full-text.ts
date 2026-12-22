// Custom build (board-lead-full-text, owner 22.12): a lead's whole summary and newest answer, read from its
// chat when the row is opened, so the board's own poll stays small. The Mac and the phone share it.
import type { AgentSessionHistoryPage } from './agent-session/agent-session-wire'
import { agentSessionCurrentContextRows } from './agent-session/conversation-context/agent-session-context-clear'
import { isRootAgentJournalItem } from './agent-session/journal/agent-session-journal-producer'
import type { AgentJournalCursor } from './agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from './agent-session/journal/agent-session-journal-types'
import { hasLeadStatusBlock } from './agent-session/requests/lead-summary-pin'
import { isTextBlock } from './native-chat/native-chat-types'

export type HqBoardFullPart = {
  kind: 'summary' | 'new' | 'last'
  /** Null when only the board's own cut text is at hand. */
  at: number | null
  text: string
}

export type HqBoardChatReader = {
  item: (itemId: string) => Promise<AgentJournalRenderItem | null>
  /** The chat's newest rows, or those before `cursor`. */
  page: (
    cursor: AgentJournalCursor | null,
    limit: number
  ) => Promise<Pick<AgentSessionHistoryPage, 'items' | 'hasOlder' | 'window'>>
}

const PAGE_ITEMS = 40
// A lead deep in tool calls can have its last words several pages back.
const MAX_PAGES = 8

function assistantText(item: AgentJournalRenderItem | null): { at: number; text: string } | null {
  if (item?.body.kind !== 'message' || item.body.role !== 'assistant') {
    return null
  }
  const text = item.body.blocks
    .filter(isTextBlock)
    .map((block) => block.text)
    .join('\n\n')
    .trim()
  return text ? { at: item.body.completedAt ?? item.observedAt, text } : null
}

async function newestAnswerId(read: HqBoardChatReader): Promise<string> {
  let cursor: AgentJournalCursor | null = null
  for (let turn = 0; turn < MAX_PAGES; turn += 1) {
    const page = await read.page(cursor, PAGE_ITEMS)
    const current = agentSessionCurrentContextRows(page.items)
    // The Mac's history also holds what the lead's subagents say.
    const found = current.items.findLast(
      (item) => isRootAgentJournalItem(item) && assistantText(item)
    )
    if (found) {
      return found.itemId
    }
    if (!page.hasOlder || current.sequence > 0) {
      break
    }
    cursor = page.window.nextCursor
  }
  throw new Error('no answer in the chat')
}

async function wholeText(read: HqBoardChatReader, itemId: string) {
  // Why by id: a history page may hold a long message shortened.
  const whole = assistantText(await read.item(itemId))
  if (!whole) {
    throw new Error('the message is gone from the chat')
  }
  return whole
}

/** Throws when any of it cannot be read whole. */
export async function readHqBoardFullText(
  read: HqBoardChatReader,
  /** The pinned summary; null while the summary, if any, is the newest answer itself. */
  summaryItemId: string | null
): Promise<HqBoardFullPart[]> {
  const newestId = await newestAnswerId(read)
  const newest = await wholeText(read, newestId)
  if (summaryItemId && summaryItemId !== newestId) {
    const summary = await wholeText(read, summaryItemId)
    return [
      { kind: 'summary', ...summary },
      { kind: 'new', ...newest }
    ]
  }
  const isSummary = !!summaryItemId || hasLeadStatusBlock(newest.text)
  return [{ kind: isSummary ? 'summary' : 'last', ...newest }]
}

/** What the row already holds, for when the chat cannot be read. */
export function hqBoardPartsAtHand(row: {
  summary: string | null
  newer: { at: number; text: string } | null
}): HqBoardFullPart[] {
  return [
    ...(row.summary
      ? [
          {
            kind: row.newer ? ('summary' as const) : ('last' as const),
            at: null,
            text: row.summary
          }
        ]
      : []),
    ...(row.newer ? [{ kind: 'new' as const, ...row.newer }] : [])
  ]
}

export type HqBoardOpenRow = {
  /** Null until the first read ends, and after it if that read failed. */
  parts: readonly HqBoardFullPart[] | null
  /** The newest read failed. */
  failed: boolean
}

type Want = { version: string; read: () => Promise<HqBoardFullPart[]> }

/** The rows the owner opened, kept outside the rows: a board refresh or a scroll remounts those. */
export class HqBoardOpenRows {
  private readonly rows = new Map<string, HqBoardOpenRow>()
  private readonly wants = new Map<string, Want>()
  private readonly reading = new Set<string>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly get = (key: string): HqBoardOpenRow | undefined => this.rows.get(key)

  /** `drawn`: what a row still folding away shows, so a quick reopen need not wait for the read. */
  open(key: string, want: Want, drawn?: HqBoardOpenRow): void {
    this.set(key, drawn ?? { parts: null, failed: false })
    this.follow(key, want)
  }

  close(key: string): void {
    this.rows.delete(key)
    this.wants.delete(key)
    this.emit()
  }

  /** Reads an open row again once its chat said something new; the old text stays until then. */
  follow(key: string, want: Want): void {
    if (!this.rows.has(key) || this.wants.get(key)?.version === want.version) {
      return
    }
    this.wants.set(key, want)
    if (!this.reading.has(key)) {
      this.reading.add(key)
      void this.read(key, want)
    }
  }

  private async read(key: string, first: Want): Promise<void> {
    for (let want = first; ;) {
      const parts = await want.read().catch(() => null)
      const latest = this.wants.get(key)
      const row = this.rows.get(key)
      if (latest === want || !latest || !row) {
        this.reading.delete(key)
      }
      if (!latest || !row) {
        return
      }
      this.set(key, { parts: parts ?? row.parts, failed: !parts })
      if (latest === want) {
        return
      }
      want = latest
    }
  }

  private set(key: string, row: HqBoardOpenRow): void {
    this.rows.set(key, row)
    this.emit()
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener())
  }
}
