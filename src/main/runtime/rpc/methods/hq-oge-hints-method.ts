// Custom build (oge-hint): `hq.ogeHints` — what OGE wrote down for the open incoming cards, and why
// they are drawn the old way although the owner's switch says `oge`.
import { defineMethod } from '../core'
import { readOgeHints } from '../../../hq-today/oge-hints'
import { ogeWhyNow } from '../../../hq-today/oge-view-source'

export const HQ_OGE_HINTS_METHODS = [
  defineMethod({
    name: 'hq.ogeHints',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => ({ hints: await readOgeHints(), why: ogeWhyNow() })
  })
] as const
