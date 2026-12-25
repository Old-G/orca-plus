// Custom build (owner-asks, F1): `hq.ownerAsks` — the owner's messages and what became of each;
// `hq.askSeen` — an answer stood in front of him; `hq.showAsks` — he turned the outline on or off.
import { defineMethod } from '../core'
import {
  HqAskSeenParams,
  HqShowAsksParams
} from '../../../../shared/rpc-contract/hq-journal-params'
import { hqOwnerAsks } from '../../../hq-today/hq-owner-asks'

export const HQ_OWNER_ASKS_METHODS = [
  defineMethod({
    name: 'hq.ownerAsks',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => {
      const seen = runtime.pulseOwnerAsksSeen()
      return { shown: seen.shown(), asks: await hqOwnerAsks.list(seen) }
    }
  }),
  defineMethod({
    name: 'hq.showAsks',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqShowAsksParams,
    handler: async ({ shown }, { runtime }) => {
      runtime.pulseOwnerAsksSeen().show(shown, Date.now())
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'hq.askSeen',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAskSeenParams,
    handler: async ({ sessionId, asks }, { runtime }) => {
      runtime.pulseOwnerAsksSeen().note(sessionId, asks, Date.now())
      return { ok: true as const }
    }
  })
] as const
