import * as z from 'zod'
import { reviewCommand } from '../hq-work-review'
import { MAX_OUTGOING_BODY_LENGTH } from '../outgoing-approval/outgoing-action'

const draftId = z.string().min(1).max(256)
const room = z.string().min(1).max(200).nullable()
const reply = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve') }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z
    .object({
      action: z.literal('edit'),
      text: z
        .string()
        .max(MAX_OUTGOING_BODY_LENGTH)
        .refine((s) => !!s.trim())
    })
    .strict(),
  z.object({ action: z.literal('revise'), note: z.string().trim().min(1).max(1000) }).strict()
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
    .strict()
])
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
  work: z.string().nullable()
})
export const boardResult = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('denied') }),
  z.object({ kind: z.literal('changed') }),
  z.object({ kind: z.literal('saved') }),
  z.object({
    kind: z.literal('list'),
    items: z.array(z.object({ draftId, room, title: z.string() }))
  }),
  z.object({ kind: z.literal('preview'), preview: boardPreview })
])
export type BoardRequest = z.infer<typeof HqBoardReviewParams>
export type BoardResult = z.infer<typeof boardResult>
export type BoardPreview = z.infer<typeof boardPreview>
