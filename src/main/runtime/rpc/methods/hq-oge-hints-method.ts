// Custom build (oge-hint): `hq.ogeHints` — what OGE wrote down for the open incoming cards.
import { defineMethod } from '../core'
import { readOgeHints } from '../../../hq-today/oge-hints'

export const HQ_OGE_HINTS_METHODS = [
  defineMethod({
    name: 'hq.ogeHints',

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => ({ hints: await readOgeHints() })
  })
] as const
