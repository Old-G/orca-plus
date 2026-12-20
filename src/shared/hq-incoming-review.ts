// Main owns all evidence, validation and delivery. Neither source text nor a destination is trusted IPC authority.
import * as z from 'zod'

import type { PulseInboxItem } from './pulse-types'

export const HQ_INCOMING_REVIEW_ACTION = 'hq-incoming-review'
export function isIncomingReview(
  item: Pick<PulseInboxItem, 'actions' | 'doneAt'> | null | undefined
): boolean {
  return (
    !!item && item.doneAt === null && item.actions.some((a) => a.id === HQ_INCOMING_REVIEW_ACTION)
  )
}

export type IncomingProvider = 'slack' | 'clickup' | 'gitlab' | 'unknown'
export type IncomingMode = 'manual' | 'legacy'
export type IncomingTarget = {
  id: string
  label: string
  sessionId?: string
  room: string
  workId: string
  work: string
  kind: 'chat' | 'new'
  project: string | null
  why: string
}
export type IncomingEvidence = {
  kind: 'question' | 'reply' | 'work' | 'conversation' | 'conflict' | 'source'
  title: string
  at?: number
  url?: string
  id?: string
  groupId?: string
  origin?: 'source' | 'waiting' | 'plan' | 'history' | 'correction' | 'assignment'
  supersedes?: string
  relation?: 'supports' | 'competes' | 'context'
}
export type IncomingReview = {
  itemId: string
  revision: string
  source: IncomingProvider
  author: string
  original: string
  link: string | null
  question: string | null
  questionLink: string | null
  work: string | null
  room: string | null
  summary: string
  reasons: string[]
  doubts?: string[]
  evidence: IncomingEvidence[]
  blockers: string[]
  targets: IncomingTarget[]
  suggested: string | null
  next: string
  body: string
  canSkip: boolean
  state: 'open' | 'queued' | 'unknown'
}
export type IncomingAnalysisInput = Pick<
  IncomingReview,
  'author' | 'original' | 'question' | 'work' | 'next' | 'evidence'
> & {
  provider: IncomingProvider
  sourceGroup: string
  revision: string
  blockers: readonly string[]
}
export type IncomingAnalysis = Pick<IncomingReview, 'summary' | 'next' | 'reasons' | 'doubts'>
const id = z.string().min(1).max(512)
const revision = z.string().regex(/^[\da-f]{64}$/)
const item = { itemId: id }
const decision = { ...item, revision }
export const incomingReviewRequest = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mode') }).strict(),
  z.object({ type: z.literal('setMode'), mode: z.enum(['manual', 'legacy']) }).strict(),
  z.object({ type: z.literal('inspect'), ...item }).strict(),
  z
    .object({
      type: z.literal('preview'),
      ...decision,
      workId: id,
      target: id,
      body: z.string().min(1).max(12000),
      note: z.string().max(2000)
    })
    .strict(),
  z.object({ type: z.literal('confirm'), token: revision }).strict(),
  z.object({ type: z.literal('status'), ...item }).strict(),
  z.object({ type: z.literal('skip'), ...decision }).strict()
])
export type IncomingReviewRequest = z.infer<typeof incomingReviewRequest>
export type IncomingReviewResult =
  | {
      kind: 'mode'
      warning?: string
      mode: IncomingMode
      stats?: {
        accepted: number
        edited: number
        skipped: number
        pending: number
        total?: number
        untouched?: number
        changedTarget?: number
        changedWork?: number
        changedText?: number
        open?: number
        since?: number | null
      }
    }
  | { kind: 'review'; review: IncomingReview }
  | { kind: 'preview'; packet: string; target: IncomingTarget; expires: number; token: string }
  | {
      kind:
        | 'accepted'
        | 'queued'
        | 'unknown'
        | 'skipped'
        | 'changed'
        | 'denied'
        | 'unavailable'
        | 'rejected'
      message: string
    }
