import { expect, it } from 'vitest'
import type { IncomingAnalysisInput, IncomingEvidence } from '../../shared/hq-incoming-review'
import { analyzeIncoming } from './hq-incoming-analysis'
import { reviewEvidence } from './hq-incoming-evidence-roots'

const source: IncomingEvidence = {
  id: 's',
  groupId: 'source',
  kind: 'source',
  origin: 'source',
  relation: 'context',
  title: 'Reviewer',
  at: 9
}
const question: IncomingEvidence = {
  id: 'q',
  groupId: 'waiting',
  kind: 'question',
  origin: 'waiting',
  relation: 'supports',
  title: 'Which draft?',
  at: 1
}
const work: IncomingEvidence = {
  id: 'w',
  groupId: 'plan',
  kind: 'work',
  origin: 'plan',
  relation: 'supports',
  title: 'Check the draft'
}
const correction: IncomingEvidence = {
  id: 'c',
  groupId: 'waiting',
  kind: 'reply',
  origin: 'correction',
  relation: 'competes',
  title: 'Use an older draft',
  at: 5
}
function input(...rows: IncomingEvidence[]): IncomingAnalysisInput {
  return {
    provider: 'slack',
    sourceGroup: 'source',
    revision: 'current',
    author: source.title,
    original: 'Reviewer: The second draft',
    question: question.title,
    work: work.title,
    next: 'Unverified next step',
    evidence: [source, question, work, ...rows],
    blockers: []
  }
}

it('withdraws a root from both sides and counts all copies of a work once', () => {
  const copies = input(work, { ...work, id: 'goal' }, { ...work, id: 'step', title: 'Check' })
  expect(reviewEvidence(copies).margins).toEqual([2, 1, 0])
  expect(reviewEvidence(input(correction)).margins).toEqual([1, 0, 0])
  expect(reviewEvidence(input({ ...correction, groupId: 'separate' })).margins).toEqual([1, 0, -1])
  expect(analyzeIncoming(input(correction)).reasons).not.toEqual(
    analyzeIncoming(input({ ...correction, groupId: 'separate' })).reasons
  )
  const shared = input()
  shared.evidence = [source, question, { ...work, groupId: question.groupId }]
  expect(reviewEvidence(shared).margins).toEqual([2, 0, 0])
  expect(analyzeIncoming(shared).reasons).not.toEqual(analyzeIncoming(copies).reasons)
})

it('retires only explicitly corrected versions within a single acyclic reply history', () => {
  const retired: IncomingEvidence = {
    ...correction,
    id: 'r',
    title: 'Reverted',
    supersedes: 'c',
    relation: 'context',
    at: 6
  }
  expect(reviewEvidence(input(retired, correction, correction)).margins).toEqual([2, 1, 0])
  expect(reviewEvidence(input(correction, { ...retired, supersedes: undefined })).linked).toBe(
    false
  )
  for (const sample of [
    input(retired),
    input(correction, { ...retired, groupId: 'other' }),
    input(correction, { ...retired, at: 4 }),
    input(correction, retired, { ...retired, id: 'fork' }),
    input({ ...correction, at: 6, supersedes: 'r' }, retired),
    input({ ...work, title: 'Changed' })
  ]) {
    expect(reviewEvidence(sample).margins).toBeNull()
  }
})

it('withholds an ambiguous or incomplete link without repeating other work or host data', () => {
  for (const sample of [
    input({ ...work, id: 'w2', groupId: 'other' }),
    input({
      kind: 'conflict',
      title: 'Hidden work',
      id: 'alt',
      origin: 'assignment',
      relation: 'competes'
    }),
    { ...input(), blockers: ['Private blocker'] },
    { ...input(), revision: '' },
    { ...input(), sourceGroup: 'other' }
  ]) {
    const result = analyzeIncoming(sample)
    expect(result.doubts?.length).toBeGreaterThan(0)
    expect(result.reasons).toHaveLength(0)
    expect(JSON.stringify(result)).not.toMatch(
      /Which draft|Hidden work|Private blocker|Unverified next/
    )
  }
})

it('preserves a late negation as a whole quote without turning it into an action', () => {
  const warning = 'Не публикуйте до ответа.'
  const result = analyzeIncoming({
    ...input(),
    original: `Да. ${'Подробности. '.repeat(40)}\n${warning}`
  })
  expect(result.summary).toContain(`«${warning}»`)
  expect(result.summary).not.toContain('Да.')
  expect(result.next).not.toContain(warning)
  expect(result.doubts?.length).toBeGreaterThan(0)
})

it('keeps a restriction outside a quote and excludes the quoted lines as independent answers', () => {
  for (const original of ['> Go ahead\nDo not post.', 'Do not post.\n>>> Go ahead\nApproved']) {
    const result = analyzeIncoming({ ...input(), original })
    expect(result.summary).toContain('«Do not post.»')
    expect(result.summary).not.toMatch(/Go ahead|Approved/)
    expect(result.reasons).toHaveLength(0)
    expect(result.doubts?.length).toBeGreaterThan(0)
  }
})
