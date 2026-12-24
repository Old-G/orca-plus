import type { OgeVerifyContext } from '../../kernel/part'
import { lessonsOfDay } from './lessons'
import { ownerWaits } from './owner-waits'
import { briefOfWork, unreadPlans } from './read-works'
import { briefGaps, type BriefGap } from './work-brief'
import { workProof } from './work-evidence'

const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** `oge verify g7 [works | waits]`: the counts, or every work or every wait with its source. */
export function verifyProof({ tx, args }: OgeVerifyContext): string[] {
  const works = tx
    .all('SELECT w.id, w.key FROM work w JOIN proof_plan p ON p.work_id = w.id ORDER BY w.key')
    .map((row) => ({
      key: String(row.key),
      proof: workProof(tx, String(row.id)),
      brief: briefOfWork(tx, String(row.id))
    }))
  const inState = (state: string): number =>
    works.filter(({ proof }) => proof.state === state).length
  const rows = works.flatMap(({ proof }) => proof.rows)
  const done = rows.filter((row) => row.reported !== null)
  const passed = done.filter((row) => row.check?.passed)
  const failed = done.filter((row) => row.check && !row.check.passed)
  const has = (gap: BriefGap): number =>
    works.filter(({ brief }) => brief && !briefGaps(brief).includes(gap)).length
  const waits = ownerWaits(tx)
  const kinds = (kind: string): number => waits.filter((wait) => wait.kind === kind).length
  const midnight = new Date(tx.now()).setHours(0, 0, 0, 0)
  const lines = [
    `EVIDENCE works=${works.length} checked=${inState('checked')} reported=${inState('reported')} none=${inState('none')}`,
    `ROWS done=${done.length} checked=${passed.length} failed=${failed.length} word_only=${done.length - passed.length - failed.length}`,
    `BRIEF goal=${has('goal')} criteria=${has('criteria')} leaves_out=${has('leavesOut')} limit=${has('limit')} stops=${has('stops')} unread=${unreadPlans(tx).length}`,
    `FOR_YOU ${waits.length} cards=${kinds('card')} questions=${kinds('question')} waits=${kinds('wait')} repeats=${waits.reduce((sum, wait) => sum + wait.also.length, 0)}`,
    `LESSONS today=${lessonsOfDay(tx, midnight, tx.now() + 1).length}`
  ]
  if (args[0] === 'works') {
    for (const { key, proof } of works) {
      lines.push(`${proof.state} ${key}`)
      for (const row of proof.rows) {
        const check = row.check
          ? `${row.check.passed ? 'PASSED' : 'FAILED'} «${row.check.output}» ${row.check.source}`
          : 'no output'
        lines.push(`  ${row.row} ${row.reported === null ? 'open' : 'done'} · ${check}`)
      }
    }
  }
  if (args[0] === 'waits') {
    for (const wait of waits) {
      const also = wait.also.length > 0 ? ` +${wait.also.join(' +')}` : ''
      lines.push(
        `${wait.kind} ${day(wait.since)} ${wait.title} [${wait.workTitle ?? wait.work ?? '-'}] ${wait.source}${also}`
      )
    }
  }
  return lines
}
