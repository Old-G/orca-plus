import * as z from 'zod'
import { reviewCommand } from '../hq-work-review'
import { MAX_OUTGOING_BODY_LENGTH } from '../outgoing-approval/outgoing-action'

const draftId = z.string().min(1).max(256)
const room = z.string().min(1).max(200).nullable()
// Why optional: a page or app from before the choices sends none and gets the card's defaults.
const sendChoice = z
  .object({
    threadTs: z.string().max(40).optional(),
    workId: z.string().max(80).optional(),
    moveTo: z.enum(['clickup', 'slack']).optional()
  })
  .strict()
const note = z.string().trim().min(1).max(1000)
const reply = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('approve'),
      choice: sendChoice
        .extend({ always: z.literal(true).optional() })
        .strict()
        .optional()
    })
    .strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z
    .object({
      action: z.literal('edit'),
      text: z
        .string()
        .max(MAX_OUTGOING_BODY_LENGTH)
        .refine((s) => !!s.trim()),
      choice: sendChoice.optional()
    })
    .strict(),
  z.object({ action: z.literal('revise'), note }).strict()
])
const askReply = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), note: note.optional() }).strict(),
  z.object({ action: z.literal('reject'), note: note.optional() }).strict(),
  z.object({ action: z.literal('again') }).strict(),
  z.object({ action: z.literal('drop') }).strict()
])
export const HqBoardReviewParams = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('work'), command: reviewCommand.omit({ successor: true }).strict() })
    .strict(),
  z.object({ kind: z.literal('list'), room }).strict(),
  z.object({ kind: z.literal('preview'), draftId }).strict(),
  z
    .object({
      kind: z.literal('decide'),
      draftId,
      token: z.string().length(64),
      expires: z.number().int(),
      reply
    })
    .strict(),
  // Custom build (agent-permission): what a chat asks the owner itself, not a held call.
  z.object({ kind: z.literal('ask'), draftId }).strict(),
  z
    .object({
      kind: z.literal('answer'),
      draftId,
      token: z.string().length(64),
      expires: z.number().int(),
      reply: askReply
    })
    .strict()
])
const task = z.object({ id: z.string(), url: z.string().nullable(), name: z.string().nullable() })
/** `again`: decided, but the asking chat did not take the answer. `chat`: a chat asked and hears it. */
const boardAsk = z.object({
  kind: z.enum(['request', 'again', 'draft']),
  chat: z.boolean(),
  /** What `again` repeats. */
  given: z.enum(['approved', 'rejected']).optional()
})
export const boardPreview = z.object({
  draftId,
  room,
  title: z.string(),
  body: z.string(),
  target: z.string(),
  thread: z.string().nullable(),
  editable: z.boolean(),
  expires: z.number(),
  token: z.string().length(64),
  work: z.string().nullable(),
  // What the Mac's card shows beside the text; absent from a Mac that does not send it.
  place: z.string().nullable().optional(),
  source: z
    .object({
      author: z.string().nullable(),
      where: z.string().nullable(),
      at: z.number(),
      text: z.string(),
      link: z.string().nullable()
    })
    .nullable()
    .optional(),
  move: z
    .discriminatedUnion('to', [
      z.object({ to: z.literal('clickup'), task }),
      z.object({ to: z.literal('slack'), task: task.nullable() })
    ])
    .nullable()
    .optional(),
  threads: z.array(z.object({ ts: z.string(), at: z.number(), said: z.string() })).optional(),
  workOptions: z
    .object({
      current: z.string(),
      suggested: z.boolean(),
      choices: z.array(z.object({ id: z.string(), title: z.string(), why: z.string() }))
    })
    .nullable()
    .optional(),
  always: z.object({ targetName: z.string() }).nullable().optional(),
  ask: boardAsk.optional()
})
export const boardResult = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('denied') }),
  // `mac-only`: still waiting, but its text cannot be shown whole here.
  z.object({ kind: z.literal('changed'), why: z.literal('mac-only').optional() }),
  z.object({ kind: z.literal('saved') }),
  z.object({
    kind: z.literal('list'),
    items: z.array(z.object({ draftId, room, title: z.string() }))
  }),
  z.object({ kind: z.literal('preview'), preview: boardPreview })
])
export type BoardRequest = z.infer<typeof HqBoardReviewParams>
export type BoardResult = z.infer<typeof boardResult>
export type BoardAsk = z.infer<typeof boardAsk>
export type BoardPreview = z.infer<typeof boardPreview>
