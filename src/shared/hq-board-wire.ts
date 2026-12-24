// Custom build (board-on-phone, owner 22.12): the Mac's Board as it last worked it out, for the phone to
// draw as is. One board per room and one for all rooms; ages come from `at`, so an old board stays true.
import * as z from 'zod'

const text = (max: number) => z.string().max(max)

export const HqBoardRowSchema = z.object({
  /** The chat's key, as in the chat list. */
  key: text(400),
  lead: z.boolean(),
  depth: z.number().int().min(0),
  name: text(300),
  project: text(200),
  letters: text(8),
  color: text(40).nullable(),
  /** Null: idle. */
  status: z.object({ label: text(60), tone: text(20) }).nullable(),
  last: text(400),
  summary: text(1200).nullable(),
  newer: z.object({ at: z.number(), text: text(400) }).nullable(),
  /** Custom build (board-lead-full-text): the pinned summary's message, for the phone to read it whole;
   *  absent while the summary is the newest answer, and from older Macs. */
  summaryItemId: text(400).optional(),
  wait: z.object({ who: text(200).nullable(), text: text(400) }).nullable(),
  /** What the chat asks of the owner. */
  ask: text(400).nullable(),
  mr: text(60).nullable(),
  /** Custom build (hq-plus-views): what the Mac's row also draws; absent from older Macs. How many chats it
   *  started, whether it needs the owner or is at work, and the report's own word (BLOCKED, …). */
  children: z.number().int().min(0).optional(),
  you: z.boolean().optional(),
  live: z.boolean().optional(),
  urgent: text(60).optional(),
  /** Whether folding its lead may hide it, and when it was opened, for «+N new»; absent from older Macs,
   *  whose leads do not fold on the phone. */
  foldable: z.boolean().optional(),
  placedAt: z.number().optional(),
  /** When the chat last spoke; 0 when unknown. */
  at: z.number()
})
export type HqBoardRow = z.infer<typeof HqBoardRowSchema>

export const HqBoardRunSchema = z.object({
  key: text(400),
  title: text(300),
  count: text(60),
  /** What the search knows its lead by, besides the title; absent from older Macs. */
  names: z.array(text(300)).optional(),
  rows: z.array(HqBoardRowSchema)
})
export type HqBoardRun = z.infer<typeof HqBoardRunSchema>

export const HqBoardProjectSchema = z.object({
  key: text(200),
  slug: text(200),
  name: text(200),
  /** Names and slugs of the part projects shown in this block, for search; absent when there are none, and
   *  from older Macs. */
  folded: z.array(text(200)).optional(),
  runs: z.array(HqBoardRunSchema)
})
export type HqBoardProject = z.infer<typeof HqBoardProjectSchema>

export const HqBoardRoomSchema = z.object({
  /** Null: all rooms. */
  room: text(200).nullable(),
  active: z.array(HqBoardProjectSchema),
  other: z.array(HqBoardProjectSchema),
  loose: z.array(HqBoardRowSchema),
  /** What the chats without a lead add up to; absent from older Macs. */
  looseCount: text(60).optional()
})
export type HqBoardRoom = z.infer<typeof HqBoardRoomSchema>

export const HQ_BOARD_DRAFTS = 500

export const HqBoardWireSchema = z.object({
  computedAt: z.number(),
  rooms: z.array(HqBoardRoomSchema).max(50),
  /** Custom build (phone-hq): the chats whose field holds an unsent text, by session and never the text;
   *  absent from older Macs. */
  drafts: z.array(text(400)).max(HQ_BOARD_DRAFTS).optional().catch(undefined)
})
export type HqBoardWire = z.infer<typeof HqBoardWireSchema>

/** The Mac sends a board at least every five minutes while its window lives. */
export const HQ_BOARD_BEAT_MS = 5 * 60_000

export function hqBoardIsStale(board: Pick<HqBoardWire, 'computedAt'>, now: number): boolean {
  return now - board.computedAt > 2 * HQ_BOARD_BEAT_MS + 60_000
}

export function hqBoardOfRoom(
  board: HqBoardWire | null | undefined,
  room: string | null
): HqBoardRoom | null {
  return board?.rooms.find((entry) => entry.room === room) ?? null
}

/** The phone's search, as the Mac's: a project's name or slug, those of the parts
 *  folded into it, or the name of one of its leads. */
export function hqBoardSearch(board: HqBoardRoom, search: string): HqBoardRoom {
  const needle = search.trim().toLowerCase()
  if (!needle) {
    return board
  }
  const found = (value: string): boolean => value.toLowerCase().includes(needle)
  return {
    ...board,
    active: [...board.active, ...board.other].filter(
      ({ name, slug, folded, runs }) =>
        found(name) ||
        found(slug) ||
        folded?.some(found) ||
        runs.some(
          (run) =>
            found(run.title) ||
            run.names?.some(found) ||
            run.rows.some((row) => row.lead && found(row.name))
        )
    ),
    other: [],
    loose: board.loose.filter((row) => found(row.name) || found(row.project))
  }
}
