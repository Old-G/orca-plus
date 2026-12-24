import type { OgeStore } from '../../store/oge-store'
import type { OgeRow, OgeTx } from '../../store/oge-tx'

/** Over this many changed lines, tests aside, a review finds most of its faults too late. */
export const SPLIT_OVER_LINES = 400

export type Finding = { id: string; severity: 'P0' | 'P1'; title: string; where: string }
export type FindingState = 'open' | 'fixed' | 'left'

/** What a reviewer is given. Round two sees the list and the fix, not the work again. */
export type ReviewTask = { round: 1; diff: string } | { round: 2; findings: Finding[]; fix: string }

export type ReviewAdvice =
  /** Too big to review at once: offer to cut it into parts. */
  | 'split'
  /** Two rounds did not settle it: offer a second solution made without seeing this one. */
  | 'second-solution'
export type ReviewStatus = {
  state: 'reviewing' | 'fixing' | 'rechecking' | 'clean' | 'unsettled'
  findings: (Finding & { state: FindingState })[]
  advice: ReviewAdvice | null
}

const ACTOR = 'proof'
const STEP: Record<ReviewStatus['state'], string> = {
  reviewing: 'the first round is not over',
  fixing: 'it waits for the fix',
  rechecking: 'the second round is not over',
  clean: 'the review is over',
  unsettled: 'both rounds are over'
}

/** One review: a list that closes after round one, one fix of all of it, and a last look at that fix. */
export class ReviewBook {
  private readonly tx: OgeTx

  constructor(private readonly store: OgeStore) {
    this.tx = store.as(ACTOR)
  }

  /** The whole step or none of it: a list cut short must not pass for a closed one. */
  private step(id: string, write: () => void): ReviewStatus {
    this.store.transaction(ACTOR, write)
    return this.status(id)
  }

  private row(id: string): OgeRow {
    const row = this.tx.all('SELECT * FROM proof_review WHERE id = ?', id)[0]
    if (!row) {
      throw new Error(`oge: no review ${id}`)
    }
    return row
  }

  private expect(id: string, state: ReviewStatus['state']): OgeRow {
    const row = this.row(id)
    if (row.state !== state) {
      throw new Error(`oge: review ${id}: ${STEP[row.state as ReviewStatus['state']]}`)
    }
    return row
  }

  private move(id: string, state: ReviewStatus['state'], fix: string | null = null): void {
    this.tx.db
      .prepare('UPDATE proof_review SET state = ?, fix = COALESCE(?, fix) WHERE id = ?')
      .run(state, fix, id)
    this.tx.event(`review.${state}`, 'review', id, {})
  }

  /** `lines`: changed ones without tests. The same id is the same review, however often it is opened. */
  open(id: string, review: { work: string; diff: string; lines: number }): ReviewStatus {
    return this.step(id, () => {
      const added = this.tx.db
        .prepare(
          `INSERT INTO proof_review (id, work_id, diff, lines, state, at) VALUES (?, ?, ?, ?, 'reviewing', ?)
           ON CONFLICT DO NOTHING`
        )
        .run(id, review.work, review.diff, review.lines, this.tx.now())
      const row = this.row(id)
      if (row.work_id !== review.work || row.diff !== review.diff) {
        throw new Error(`oge: review ${id} is of another diff; a new diff is a new review`)
      }
      if (added.changes) {
        this.tx.event('review.reviewing', 'review', id, { work: review.work, lines: review.lines })
      }
    })
  }

  /** What to hand to the reviewer now; null = nobody is to review. */
  task(id: string): ReviewTask | null {
    const row = this.row(id)
    if (row.state === 'reviewing') {
      return { round: 1, diff: String(row.diff) }
    }
    if (row.state === 'rechecking') {
      const findings = this.status(id).findings.map(({ state: _state, ...finding }) => finding)
      return { round: 2, findings, fix: String(row.fix) }
    }
    return null
  }

  /** Round one is over and the list is closed: nothing joins it later. */
  closeList(id: string, findings: readonly Finding[]): ReviewStatus {
    return this.step(id, () => {
      this.expect(id, 'reviewing')
      if (new Set(findings.map((finding) => finding.id)).size !== findings.length) {
        throw new Error(`oge: review ${id}: two findings share an id`)
      }
      for (const finding of findings) {
        this.tx.db
          .prepare(`INSERT INTO proof_finding VALUES (?, ?, ?, ?, ?, 'open')`)
          .run(id, finding.id, finding.severity, finding.title, finding.where)
      }
      this.move(id, findings.length === 0 ? 'clean' : 'fixing')
    })
  }

  /** One fix for the whole list. */
  fixed(id: string, fix: string): ReviewStatus {
    return this.step(id, () => {
      this.expect(id, 'fixing')
      if (fix.trim() === '') {
        throw new Error(`oge: review ${id}: an empty fix`)
      }
      this.move(id, 'rechecking', fix)
    })
  }

  /** The last round: a verdict on every finding of the list and on nothing else. */
  recheck(id: string, verdicts: Readonly<Record<string, 'fixed' | 'left'>>): ReviewStatus {
    return this.step(id, () => {
      this.expect(id, 'rechecking')
      const listed = this.status(id).findings.map((finding) => finding.id)
      const strange = Object.keys(verdicts).filter((finding) => !listed.includes(finding))
      const silent = listed.filter((finding) => !Object.hasOwn(verdicts, finding))
      if (strange.length > 0 || silent.length > 0) {
        throw new Error(
          `oge: review ${id}: not on the list: ${strange.join(', ') || 'none'}; no verdict: ${silent.join(', ') || 'none'}`
        )
      }
      for (const finding of listed) {
        this.tx.db
          .prepare('UPDATE proof_finding SET state = ? WHERE review = ? AND id = ?')
          .run(verdicts[finding]!, id, finding)
      }
      this.move(id, Object.values(verdicts).includes('left') ? 'unsettled' : 'clean')
    })
  }

  status(id: string): ReviewStatus {
    const row = this.row(id)
    const state = row.state as ReviewStatus['state']
    return {
      state,
      findings: this.tx
        .all('SELECT * FROM proof_finding WHERE review = ? ORDER BY rowid', id)
        .map((finding) => ({
          id: String(finding.id),
          severity: finding.severity as Finding['severity'],
          title: String(finding.title),
          where: String(finding.place),
          state: finding.state as FindingState
        })),
      advice:
        state === 'unsettled'
          ? 'second-solution'
          : state === 'reviewing' && Number(row.lines) > SPLIT_OVER_LINES
            ? 'split'
            : null
    }
  }
}
