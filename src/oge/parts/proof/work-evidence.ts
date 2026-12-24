import type { OgeTx } from '../../store/oge-tx'
import type { CheckResult } from './check-result'

export type RowProof = {
  row: string
  /** The chat's or the lead's word that the row is done; null = nobody said so yet. */
  reported: string | null
  /** What the row's Check gave, word for word; null = no output is written down anywhere. */
  check: { passed: boolean; output: string; command: string | null; source: string } | null
}
export type WorkProof = {
  /** `checked`: every row said to be done has a passed Check. One without it → `reported`. */
  state: 'checked' | 'reported' | 'none'
  rows: RowProof[]
}

// Two rows of `evidence` for one row of a plan, so a word can never overwrite a result or pass for one.
const wordId = (work: string, row: string): string => `word:${work}:${row}`
const checkId = (work: string, row: string): string => `check:${work}:${row}`

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Someone says the row is done; `claim` null = it is open again. */
export function reportRow(
  tx: OgeTx,
  work: string,
  row: string,
  word: { claim: string | null; source: string; at: number }
): void {
  const id = wordId(work, row)
  const before = tx.get('evidence', id)
  if (word.claim === null) {
    if (before) {
      tx.put('evidence', id, { kind: null })
    }
    return
  }
  tx.put('evidence', id, {
    work_id: work,
    // New words belong to nobody until `nameHolders` knows who held the row when they were written.
    ...(before?.outcome === word.claim ? {} : { chat_id: null }),
    kind: 'reported',
    claim: row,
    outcome: word.claim,
    url: word.source,
    at: before?.kind === 'reported' ? Number(before.at) : word.at
  })
}

/** What the Check gave; `result` null = the record is no longer there. */
export function checkRow(
  tx: OgeTx,
  work: string,
  row: string,
  check: {
    result: Pick<CheckResult, 'passed' | 'output'> | null
    command: string | null
    source: string
    by: string
    at: number
  }
): void {
  const id = checkId(work, row)
  const before = tx.get('evidence', id)
  if (!check.result) {
    if (before) {
      tx.put('evidence', id, { kind: null })
    }
    return
  }
  if (check.result.output.trim() === '') {
    throw new Error(`oge: a check of ${row} without its output is only a word`)
  }
  tx.put('evidence', id, {
    work_id: work,
    kind: check.result.passed ? 'verified' : 'failed',
    claim: row,
    check_cmd: check.command,
    outcome: check.result.output,
    url: check.source,
    verified_by: check.by,
    at: before?.kind && before.outcome === check.result.output ? Number(before.at) : check.at
  })
}

/** A row may change hands with no edit of its plan, and a room must not read what another room's chat said.
 *  While a plan is newer than the last read of the holders, its reports belong to nobody. */
export function nameHolders(tx: OgeTx, changedAt: (plan: string) => number): void {
  const readAt = tx.state<{ since: number }>('pulse:works_lock')?.since ?? 0
  const isKnown = new Map<string, boolean>()
  const reports = tx.all(
    `SELECT e.id, e.chat_id, h.chat, p.path FROM evidence e JOIN proof_plan p ON p.work_id = e.work_id
     LEFT JOIN (SELECT work_id, line, chat, MAX(at) FROM works_lock GROUP BY work_id, line) h
       ON h.work_id = e.work_id AND h.line = e.claim
     WHERE e.kind = 'reported'`
  )
  for (const row of reports) {
    const path = String(row.path)
    if (!isKnown.has(path)) {
      isKnown.set(path, changedAt(path) < readAt)
    }
    const chat = isKnown.get(path) ? text(row.chat) : null
    if (chat !== row.chat_id) {
      tx.put('evidence', String(row.id), { chat_id: chat })
    }
  }
}

export function workProof(tx: OgeTx, work: string): WorkProof {
  const rows = new Map<string, RowProof>()
  for (const found of tx.all(
    'SELECT * FROM evidence WHERE work_id = ? AND kind IS NOT NULL ORDER BY id DESC',
    work
  )) {
    const isWord = found.kind === 'reported'
    const row = String(found.id).slice((isWord ? wordId : checkId)(work, '').length)
    const proof = rows.get(row) ?? { row, reported: null, check: null }
    if (isWord) {
      proof.reported = text(found.outcome)
    } else {
      proof.check = {
        passed: found.kind === 'verified',
        output: String(found.outcome),
        command: text(found.check_cmd),
        source: String(found.url)
      }
    }
    rows.set(row, proof)
  }
  const all = [...rows.values()].sort((a, b) => a.row.localeCompare(b.row, 'en', { numeric: true }))
  const said = all.filter((proof) => proof.reported !== null)
  const state =
    said.length === 0 ? 'none' : said.every((proof) => proof.check?.passed) ? 'checked' : 'reported'
  return { state, rows: all }
}
