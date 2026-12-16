// Custom build (headquarters): these commands record local decisions only.
import * as z from 'zod'

const phases = ['proposed', 'accepted', 'reported', 'verified', 'declined'] as const
export const workReview = z.object({
  version: z.number(),
  attempt: z.number(),
  phase: z.enum(phases),
  scope: z.string(),
  evidence: z.string(),
  reason: z.string(),
  at: z.number(),
  lead: z.string(),
  stale: z.boolean(),
  token: z.string()
})
export type WorkReview = z.infer<typeof workReview>
export const reviewCommand = z
  .object({
    workId: z.string().min(1).max(400),
    room: z.string().min(1).max(200),
    token: z.string().length(64),
    action: z.enum(['accept', 'decline', 'report', 'verify', 'revise']),
    successor: z.string().min(1).max(200).optional(),
    note: z.string().trim().max(1000)
  })
  .strict()
export type ReviewCommand = z.infer<typeof reviewCommand>

export function reviewActions(record: WorkReview): ReviewCommand['action'][] {
  if (record.stale) {
    return ['revise']
  }
  switch (record.phase) {
    case 'proposed':
      return ['accept', 'decline', 'revise']
    case 'accepted':
      return ['report', 'revise']
    case 'reported':
      return ['verify', 'revise']
    case 'declined':
      return ['revise']
    case 'verified':
      return []
  }
}
