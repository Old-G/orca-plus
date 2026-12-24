import type { OgePart } from '../../kernel/part'
import { QUESTION_SOURCE } from './owner-waits'
import { PROOF_MIGRATIONS } from './proof-tables'
import { lookAtWorks, notePlans } from './read-works'
import { verifyProof } from './verify-proof'

export const proofPart: OgePart = {
  row: 'g7',
  name: 'proof',
  migrations: PROOF_MIGRATIONS,
  sources: [QUESTION_SOURCE],
  onEvents: notePlans,
  onPass: lookAtWorks,
  verify: verifyProof
}
