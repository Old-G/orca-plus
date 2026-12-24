import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { OgeTx } from '../../store/oge-tx'

export const LESSONS_A_DAY = 3
const LESSON_CHARS = 400
// repeated, again, second time
const REPEATED =
  /\u043f\u043e\u0432\u0442\u043e\u0440|\u0441\u043d\u043e\u0432\u0430|\u043e\u043f\u044f\u0442\u044c|\u0432\u0442\u043e\u0440\u043e\u0439 \u0440\u0430\u0437|repeat|again/iu

export type Lesson = { text: string; work: string; source: string; repeated: boolean }

/** The pitfalls a lead wrote down next to its plan (`<plan>/rakes.md`). What stood there at the first
 *  look at the plan has no day of its own, so it is kept as known and never told as today's. */
export function readLessons(tx: OgeTx, work: string, planPath: string, isFirstLook: boolean): void {
  const path = join(planPath.replace(/\.md$/, ''), 'rakes.md')
  if (!statSync(path, { throwIfNoEntry: false })) {
    return
  }
  const add = tx.db.prepare('INSERT INTO proof_lesson VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const text = /^\s*(?:[-*]|\d+[.)])\s+(.{10,})$/.exec(line)?.[1]?.trim().slice(0, LESSON_CHARS)
    if (text) {
      add.run(text, work, path, isFirstLook ? null : tx.now())
    }
  }
}

/** Up to three for the day that starts at `from`: the repeated ones first, one of each work before a second. */
export function lessonsOfDay(tx: OgeTx, from: number, to: number): Lesson[] {
  const lessons = tx
    .all('SELECT * FROM proof_lesson WHERE at >= ? AND at < ? ORDER BY at DESC, text', from, to)
    .map((row) => ({
      text: String(row.text),
      work: String(row.work_id),
      source: String(row.source),
      repeated: REPEATED.test(String(row.text))
    }))
    .sort((a, b) => Number(b.repeated) - Number(a.repeated))
  const works = new Set<string>()
  const firsts = lessons.filter((lesson) => !works.has(lesson.work) && works.add(lesson.work))
  return [...firsts, ...lessons.filter((lesson) => !firsts.includes(lesson))].slice(
    0,
    LESSONS_A_DAY
  )
}
