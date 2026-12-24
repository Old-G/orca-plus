// Custom build (owner-asks, F1): `hq.ownerAsks` — the owner's messages and what became of each;
// `hq.askSeen` — an answer stood in front of him. The Mac and the phone call the same two.
import { defineMethod } from '../core'
import { HqAskSeenParams } from '../../../../shared/rpc-contract/hq-journal-params'
import { hqOwnerAsks } from '../../../hq-today/hq-owner-asks'

export const HQ_OWNER_ASKS_METHODS = [
  defineMethod({
    name: 'hq.ownerAsks',

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => ({
      asks: await hqOwnerAsks.list(runtime.pulseOwnerAsksSeen())
    })
  }),
  defineMethod({
    name: 'hq.askSeen',

    permission: 'workspace',
    share: 'not-shared',
    params: HqAskSeenParams,
    handler: async ({ sessionId, askIds }, { runtime }) => {
      runtime.pulseOwnerAsksSeen().note(sessionId, askIds, Date.now())
      return { ok: true as const }
    }
  })
] as const
