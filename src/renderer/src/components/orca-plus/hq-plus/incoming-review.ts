import { hqSourceService } from '../../../../../shared/hq-source-link'
import type {
  IncomingReview,
  IncomingReviewRequest,
  IncomingReviewResult,
  IncomingTarget
} from '../../../../../shared/hq-incoming-review'

type Preview = Extract<IncomingReviewResult, { kind: 'preview' }>
type Draft = { body: string; note: string; target: string | null }
type Read = Extract<
  IncomingReviewRequest,
  { type: 'inspect' | 'status' | 'preview' | 'confirm' | 'skip' }
>
type Outcome = 'accepted' | 'skipped' | 'queued' | 'unknown'
type Problem = 'changed' | 'expired' | 'denied' | 'unavailable' | 'rejected'
type View = {
  review?: IncomingReview
  edits: Partial<Draft>
  preview?: Preview
  busy?: Read['type']
  outcome?: Outcome
  problem?: Problem
  reason?: string
  compare?: boolean
}
export type IncomingRequest = (request: IncomingReviewRequest) => Promise<IncomingReviewResult>

export function incomingDraft(view: View): Draft {
  const { review, edits } = view
  return {
    body: review?.body ?? '',
    note: review?.next ?? '',
    target: review?.suggested ?? null,
    ...edits
  }
}

export function chosenChat(view: View): IncomingTarget | undefined {
  const draft = incomingDraft(view)
  const choices = view.review?.targets.filter((target) => target.id === draft.target)
  return choices?.length === 1 ? choices[0] : undefined
}

export function canPreview(view: View): boolean {
  const { review, busy, outcome, compare, problem } = view
  const { body, note } = incomingDraft(view)
  return (
    !busy &&
    !outcome &&
    !compare &&
    (!problem || problem === 'expired') &&
    !!review &&
    review.state === 'open' &&
    !review.blockers.length &&
    !!chosenChat(view) &&
    !!body.trim() &&
    body.length <= 12_000 &&
    note.length <= 2_000
  )
}

// Only explicit evidence links from the host are actionable. Never parse URLs out of a quotation.
export function incomingLink(raw: string | null | undefined): string | null {
  if (!raw || !/^https:\/\//i.test(raw) || /[\s\\]/.test(raw)) {
    return null
  }
  try {
    const url = new URL(raw)
    const service = hqSourceService(url.href)
    return !service || service === 'gmail' || url.username || url.password || url.port
      ? null
      : url.href
  } catch {
    return null
  }
}

function sameChat(a: IncomingTarget, b: IncomingTarget): boolean {
  return (
    a.id === b.id &&
    ('sessionId' in a ? a.sessionId : null) === ('sessionId' in b ? b.sessionId : null) &&
    a.workId === b.workId &&
    a.room === b.room &&
    a.kind === b.kind &&
    a.project === b.project &&
    a.work === b.work &&
    a.label === b.label
  )
}

// Screen-scoped. A room switch may unmount the editor, never publish a draft to another card.
export class IncomingCard {
  readonly id: string
  private view: View = { edits: {} }
  private generation = 0
  private listeners = new Set<() => void>()

  constructor(id: string) {
    this.id = id
  }

  current = (): View => this.view
  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify)
    return () => this.listeners.delete(notify)
  }
  private update(view: View): void {
    this.view = view
    for (const notify of this.listeners) {
      notify()
    }
  }

  invalidate(): void {
    const { busy } = this.view
    if (busy === 'confirm' || busy === 'skip' || busy === 'status') {
      return
    }
    this.generation++
    this.update({ ...this.view, busy: undefined, preview: undefined })
  }

  change(edits: Partial<Draft>): void {
    if (this.view.outcome || (this.view.busy && this.view.busy !== 'preview')) {
      return
    }
    this.invalidate()
    this.update({ ...this.view, edits: { ...this.view.edits, ...edits } })
  }

  reconcile(keepEdits: boolean): void {
    if (this.view.busy || !this.view.compare) {
      return
    }
    this.update({ ...this.view, compare: false, edits: keepEdits ? this.view.edits : {} })
  }

  expire(preview: Preview): void {
    if (this.view.preview === preview && Date.now() >= preview.expires) {
      this.update({ ...this.view, preview: undefined, problem: 'expired' })
    }
  }

  async run(
    type: Read['type'],
    request: IncomingRequest,
    before: View = this.view
  ): Promise<Outcome | undefined> {
    if (
      before !== this.view ||
      before.busy ||
      before.outcome === 'accepted' ||
      before.outcome === 'skipped' ||
      (before.outcome && type !== 'status')
    ) {
      return
    }
    const itemId = this.id
    const { review, preview } = before
    const target = chosenChat(before)
    let input: Read
    if (type === 'inspect' || type === 'status') {
      input = { type, itemId }
    } else {
      if (
        !review ||
        before.compare ||
        review.state !== 'open' ||
        (before.problem && before.problem !== 'expired')
      ) {
        return
      }
      const revision = review.revision
      if (type === 'skip') {
        if (!review.canSkip) {
          return
        }
        input = { type, itemId, revision }
      } else if (type === 'preview') {
        if (!target || !canPreview(before)) {
          return
        }
        const { body, note } = incomingDraft(before)
        input = { type, itemId, revision, target: target.id, workId: target.workId, body, note }
      } else {
        if (!preview || !target || !sameChat(preview.target, target)) {
          return
        }
        if (Date.now() >= preview.expires) {
          this.expire(preview)
          return
        }
        input = { type, token: preview.token }
      }
    }
    const epoch = ++this.generation
    const base: View = {
      review,
      edits: before.edits,
      outcome: before.outcome,
      compare: before.compare
    }
    this.update({ ...base, busy: type })
    let result: IncomingReviewResult
    let recheck: string | undefined
    try {
      result = await request(input)
      if (type === 'status' && (result.kind === 'rejected' || result.kind === 'changed')) {
        // A missing receipt does not grant a retry. Keep the row busy until main rechecks it.
        recheck = result.message
        base.outcome = undefined
        result = await request({ type: 'inspect', itemId })
      }
    } catch {
      result = {
        kind: type === 'confirm' || type === 'skip' ? 'unknown' : 'unavailable',
        message: ''
      }
    }
    if (epoch !== this.generation) {
      return
    }
    const kind = result?.kind
    if ((type === 'confirm' || type === 'skip') && (!kind || kind === 'unavailable')) {
      this.update({ ...base, outcome: 'unknown' })
      return 'unknown'
    }
    if (
      kind === 'review' &&
      (type === 'inspect' || recheck !== undefined) &&
      result.review.itemId === itemId
    ) {
      const fresh = result.review
      const changed = !!review && fresh.revision !== review.revision
      const outcome = fresh.state === 'open' ? undefined : fresh.state
      this.update({
        ...base,
        review: fresh,
        outcome,
        compare: before.compare || changed,
        reason: outcome === 'unknown' ? recheck : undefined
      })
    } else if (
      kind === 'preview' &&
      type === 'preview' &&
      target &&
      sameChat(result.target, target) &&
      result.packet.trim() &&
      Number.isFinite(result.expires) &&
      result.expires > Date.now()
    ) {
      this.update({ ...base, preview: result })
    } else if (
      kind === 'accepted' ||
      kind === 'skipped' ||
      kind === 'queued' ||
      kind === 'unknown'
    ) {
      this.update({ ...base, outcome: kind, reason: result.message })
      return kind
    } else {
      const reason = result && 'message' in result ? result.message : undefined
      const problem =
        kind === 'denied' || kind === 'changed' || kind === 'rejected' ? kind : 'unavailable'
      this.update({ ...base, problem, reason })
    }
    return undefined
  }
}
