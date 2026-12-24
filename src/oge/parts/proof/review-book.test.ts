import { afterEach, beforeEach, expect, test } from 'vitest'
import { OgeStore } from '../../store/oge-store'
import { proofPart } from './part'
import { ReviewBook, type Finding } from './review-book'

const lost: Finding = { id: 'f1', severity: 'P0', title: 'loses a row', where: 'a.ts:1' }
const twice: Finding = { id: 'f2', severity: 'P1', title: 'sends twice', where: 'b.ts:2' }
let store: OgeStore
let book: ReviewBook

beforeEach(() => {
  store = new OgeStore(':memory:', [proofPart])
  book = new ReviewBook(store)
  book.open('r1', { work: 'W1', diff: 'base..one', lines: 120 })
})
afterEach(() => store.close())

test('a review closes its list of findings', () => {
  expect(() => book.closeList('r1', [lost, { ...twice, id: 'f1' }])).toThrow('share an id')
  expect(book.status('r1')).toMatchObject({ state: 'reviewing', findings: [] })
  expect(book.closeList('r1', [lost, twice]).state).toBe('fixing')
  expect(() => book.closeList('r1', [{ ...lost, id: 'f3' }])).toThrow('it waits for the fix')
  expect(book.status('r1').findings.map(({ id }) => id)).toEqual(['f1', 'f2'])
  expect(() => book.fixed('r1', '  ')).toThrow('an empty fix')
  book.fixed('r1', 'one..two')
  expect(() => book.fixed('r1', 'one..three')).toThrow('the second round is not over')
})

test('the second review round sees the closed list and the fix only', () => {
  expect(book.task('r1')).toEqual({ round: 1, diff: 'base..one' })
  book.closeList('r1', [lost, twice])
  expect(book.task('r1')).toBeNull()
  book.fixed('r1', 'one..two')
  expect(book.task('r1')).toEqual({ round: 2, findings: [lost, twice], fix: 'one..two' })
  expect(() => book.recheck('r1', { f1: 'fixed', f2: 'fixed', f3: 'left' })).toThrow(
    'not on the list: f3'
  )
  expect(() => book.recheck('r1', { f1: 'fixed' })).toThrow('no verdict: f2')
  expect(book.recheck('r1', { f1: 'fixed', f2: 'fixed' })).toMatchObject({
    state: 'clean',
    advice: null
  })
  expect(book.task('r1')).toBeNull()
  expect(() => book.recheck('r1', { f1: 'left', f2: 'left' })).toThrow('the review is over')
})

test('two rounds that do not settle it ask for a second solution, never for a third round', () => {
  book.closeList('r1', [lost, twice])
  book.fixed('r1', 'one..two')
  expect(book.recheck('r1', { f1: 'fixed', f2: 'left' })).toMatchObject({
    state: 'unsettled',
    advice: 'second-solution',
    findings: [{ state: 'fixed' }, { state: 'left' }]
  })
  expect(() => book.fixed('r1', 'two..three')).toThrow('both rounds are over')
})

test('over 400 lines the advice is to split', () => {
  expect(book.open('r2', { work: 'W1', diff: 'x..y', lines: 400 }).advice).toBeNull()
  expect(book.open('r3', { work: 'W1', diff: 'x..z', lines: 401 }).advice).toBe('split')
})

test('the same review opened again is the same one, and another diff is refused', () => {
  book.closeList('r1', [lost])
  expect(book.open('r1', { work: 'W1', diff: 'base..one', lines: 120 }).state).toBe('fixing')
  expect(() => book.open('r1', { work: 'W1', diff: 'base..two', lines: 1 })).toThrow('another diff')
})
