import type { OgePart } from '../../kernel/part'
import { QUESTION_SOURCE } from './owner-waits'
import { PROOF_MIGRATIONS } from './proof-tables'
import { LOOK_SOURCE, readWorks } from './read-works'
import { verifyProof } from './verify-proof'

export const proofPart: OgePart = {
  row: 'g7',
  name: 'proof',
  migrations: PROOF_MIGRATIONS,
  sources: [QUESTION_SOURCE, LOOK_SOURCE],
  onEvents: readWorks,
  verify: verifyProof
}
