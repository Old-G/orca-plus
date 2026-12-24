import type { OgePart } from '../../kernel/part'
import { QUESTION_SOURCE } from './owner-waits'
import { PROOF_MIGRATIONS } from './proof-tables'

export const proofPart: OgePart = {
  row: 'g7',
  name: 'proof',
  migrations: PROOF_MIGRATIONS,
  sources: [QUESTION_SOURCE]
}
