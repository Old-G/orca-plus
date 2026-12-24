import type { OgePart } from '../../kernel/part'
import { DISPATCH_MIGRATIONS } from './dispatch-tables'
import { verifyDispatch } from './would-do'

/** On the live base it only says what it would do: the dispatcher itself runs in tests, on a fake window. */
export const dispatchPart: OgePart = {
  row: 'g6',
  name: 'dispatch',
  migrations: DISPATCH_MIGRATIONS,
  verify: verifyDispatch
}
