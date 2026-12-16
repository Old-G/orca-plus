import { expect, it } from 'vitest'
import { readBrainStep, type BrainWorkReader } from './brain-work-context'

it('requires the selected page, pinned flow and continuous access before projecting a verification step', async () => {
  const pin = 'a'.repeat(64)
  const task = { task_id: 'abc', status: 'Testing' }
  let access = true
  let revoked = false
  const reader: BrainWorkReader = {
    room: 'work',
    approvedDigest: pin,
    authorized: () => access,
    read: async (_tool, input) => {
      const facts = {
        flow: { path: 'pdlc/spec-first-flow.md', digest: pin, sha: 'bbbbbbb' },
        source: 'clickup',
        gate: 'not_assessed',
        page: 0,
        next_page: null
      }
      if (!input.task_id) {
        return { ...facts, tasks: [task] }
      }
      if (revoked) {
        access = false
      }
      return {
        ...facts,
        task,
        step_to_verify: 7,
        action: 'Check the reference',
        state: 'blocked',
        source_digest: pin,
        version: 3
      }
    }
  }
  expect(await readBrainStep(reader, 'work', 'abc', 0)).toMatchObject({
    task: 'abc',
    step: 7,
    state: 'blocked',
    version: 3
  })
  expect(await readBrainStep(reader, 'personal', 'abc', 0)).toBeNull()
  expect(await readBrainStep(reader, 'work', 'other', 0)).toBeNull()
  expect(
    await readBrainStep({ ...reader, approvedDigest: 'c'.repeat(64) }, 'work', 'abc', 0)
  ).toBeNull()
  revoked = true
  expect(await readBrainStep(reader, 'work', 'abc', 0)).toBeNull()
})
