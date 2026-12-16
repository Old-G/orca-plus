// Custom build (headquarters): a corporate connector is scoped to one signed-in employee and room.
import * as z from 'zod'
import type { BrainStep } from '../../shared/hq-brain-step'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const task = z.object({ task_id: taskId, status: z.string().min(1).max(160) })
const base = z.object({
  source: z.literal('clickup'),
  gate: z.literal('not_assessed'),
  flow: z.object({
    path: z.literal('pdlc/spec-first-flow.md'),
    sha: z.string().regex(/^[a-f0-9]{7,64}$/),
    digest
  }),
  page: z.number().int().min(0).max(1000),
  next_page: z.number().int().min(1).max(1000).nullable()
})
const list = base.extend({ tasks: z.array(task) })
const detail = base.extend({
  task,
  state: z.enum(['assigned', 'checking', 'blocked', 'evidence_ready']),
  source_digest: digest,
  version: z.number().int().nonnegative().safe(),
  step_to_verify: z.union([z.literal(4), z.literal(6), z.literal(7)]),
  action: z.string().trim().min(1).max(800)
})

export type BrainWorkReader = {
  room: string
  approvedDigest: string
  authorized: () => boolean
  read: (tool: 'brain_work_context', input: { page: number; task_id?: string }) => Promise<unknown>
}

export async function readBrainStep(
  reader: BrainWorkReader | null,
  room: string,
  requested: string,
  page: number
): Promise<BrainStep | null> {
  if (
    !reader ||
    room !== reader.room ||
    !taskId.safeParse(requested).success ||
    !Number.isInteger(page) ||
    page < 0 ||
    page > 1000
  ) {
    return null
  }
  try {
    if (!reader.authorized()) {
      return null
    }
    const scope = list.parse(await reader.read('brain_work_context', { page }))
    if (
      scope.page !== page ||
      scope.flow.digest !== reader.approvedDigest ||
      scope.tasks.filter((t) => t.task_id === requested).length !== 1 ||
      !reader.authorized()
    ) {
      return null
    }
    const result = detail.parse(
      await reader.read('brain_work_context', { task_id: requested, page })
    )
    if (
      !reader.authorized() ||
      result.page !== page ||
      result.task.task_id !== requested ||
      result.flow.digest !== scope.flow.digest ||
      result.flow.sha !== scope.flow.sha
    ) {
      return null
    }
    return {
      task: requested,
      step: result.step_to_verify,
      status: result.task.status,
      state: result.state,
      action: result.action,
      version: result.version,
      flow: result.flow.sha,
      readAt: Date.now()
    }
  } catch {
    return null
  }
}
