import type { IncomingAnalysisInput, IncomingEvidence } from '../../shared/hq-incoming-review'

type Row = IncomingEvidence & { id: string; groupId: string }
type Anchors = Record<'question' | 'work' | 'otherQuestion' | 'otherWork', Set<string>>

// Context Core's unit-weight case. A feature needs at most three distinct roots to survive two losses.
export function evidenceMargins(anchors: Anchors) {
  const question = [...anchors.question].slice(0, 3)
  const work = [...anchors.work].slice(0, 3)
  const otherQuestion = [...anchors.otherQuestion].slice(0, 3)
  const otherWork = [...anchors.otherWork].slice(0, 3)
  const groups = [...new Set([...question, ...work, ...otherQuestion, ...otherWork])]
  function score(a?: string, b?: string) {
    const has = (roots: string[]) => Number(roots.some((g) => g !== a && g !== b))
    return has(question) + has(work) - has(otherQuestion) - has(otherWork)
  }
  const initial = score()
  let single = initial
  let pair = initial
  for (const [i, a] of groups.entries()) {
    single = Math.min(single, score(a))
    for (let j = 0; j < i; j++) {
      pair = Math.min(pair, score(a, groups[j]))
    }
  }
  return [initial, single, Math.min(single, pair)]
}

function sameRecord(a: Row, b: IncomingEvidence): boolean {
  return (
    a.groupId === b.groupId &&
    a.origin === b.origin &&
    a.kind === b.kind &&
    a.relation === b.relation &&
    a.supersedes === b.supersedes &&
    a.title === b.title &&
    a.at === b.at &&
    a.url === b.url
  )
}

// Only an explicit, unbranched correction within one record can retire an earlier version.
function activeRows(evidence: IncomingEvidence[]): Row[] | null {
  const byId = new Map<string, Row>()
  for (const row of evidence) {
    const { id, groupId } = row
    if (
      !id?.trim() ||
      id.trim() !== id ||
      !groupId?.trim() ||
      groupId.trim() !== groupId ||
      !row.origin ||
      !row.relation ||
      !row.title.trim() ||
      (row.at !== undefined && (!Number.isFinite(row.at) || row.at < 0))
    ) {
      return null
    }
    const prior = byId.get(id)
    if (prior && !sameRecord(prior, row)) {
      return null
    }
    byId.set(id, { ...row, id, groupId })
  }
  const replaced = new Set<string>()
  for (const row of byId.values()) {
    if (row.supersedes === undefined) {
      continue
    }
    const old = byId.get(row.supersedes)
    if (
      !old ||
      row.origin !== 'correction' ||
      old.kind !== 'reply' ||
      row.kind !== 'reply' ||
      old.groupId !== row.groupId ||
      replaced.has(old.id) ||
      (old.at !== undefined && row.at !== undefined && old.at > row.at)
    ) {
      return null
    }
    replaced.add(old.id)
  }
  const active = [...byId.values()].filter((r) => !replaced.has(r.id))
  let visited = 0
  for (const head of active) {
    for (
      let row: Row | undefined = head;
      row;
      row = row.supersedes ? byId.get(row.supersedes) : undefined
    ) {
      visited++
    }
  }
  return visited === byId.size ? active : null
}

export function reviewEvidence(input: IncomingAnalysisInput) {
  const { evidence, question, work, sourceGroup } = input
  const rows = evidence.length <= 64 ? activeRows(evidence) : null
  const anchors: Anchors = {
    question: new Set(),
    work: new Set(),
    otherQuestion: new Set(),
    otherWork: new Set()
  }
  const sources = rows?.filter((r) => r.kind === 'source')
  const source = sources?.length === 1 ? sources[0] : undefined
  let partial =
    !source ||
    source.origin !== 'source' ||
    source.groupId !== sourceGroup ||
    source.title !== input.author ||
    source.relation !== 'context' ||
    !input.revision.trim() ||
    input.provider === 'unknown' ||
    !input.original.trim() ||
    input.blockers.length > 0
  const candidates = rows ?? (evidence.length <= 64 ? evidence : [])
  let conflict: 'assignment' | 'question' | 'correction' | 'work' | undefined
  for (const row of candidates) {
    if (row.kind === 'conflict' || row.relation === 'competes') {
      const assignment = row.origin === 'assignment' || row.origin === 'plan' || row.kind === 'work'
      if (assignment) {
        conflict = 'assignment'
      } else if (conflict !== 'assignment') {
        conflict = row.origin === 'correction' ? (conflict ?? 'correction') : 'question'
      }
      if (row.groupId) {
        anchors[assignment ? 'otherWork' : 'otherQuestion'].add(row.groupId)
      }
      continue
    }
    if (!row.groupId || row.groupId === sourceGroup || row.relation !== 'supports') {
      continue
    }
    if (row.kind === 'question' && row.origin === 'waiting' && row.title === question) {
      if (source?.at !== undefined && row.at !== undefined && row.at > source.at) {
        partial = true
      }
      anchors.question.add(row.groupId)
    }
    if (
      row.kind === 'work' &&
      (row.origin === 'plan' || row.origin === 'assignment') &&
      row.title === work
    ) {
      anchors.work.add(row.groupId)
    }
  }
  if (anchors.work.size > 1) {
    conflict = 'work'
    partial = true
  } else if (anchors.question.size > 1) {
    conflict ??= 'question'
    partial = true
  }
  partial ||= (!!question && !anchors.question.size) || (!!work && !!question && !anchors.work.size)
  const margins = partial ? null : evidenceMargins(anchors)
  const linked = !!margins && !conflict && !!anchors.question.size
  const plan =
    linked &&
    rows?.some(
      (r) =>
        r.kind === 'work' &&
        r.origin === 'plan' &&
        r.relation === 'supports' &&
        anchors.work.has(r.groupId) &&
        r.title === input.next
    )
  return { conflict, margins, linked, work: linked && !!anchors.work.size, plan }
}
