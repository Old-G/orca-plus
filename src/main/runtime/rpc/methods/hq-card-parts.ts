// Custom build (hq-send-to-project): a card sent to several projects, from the phone: who has it, a repeat to
// the one without, and leaving a project out.
import {
  HqCardPartsParams,
  HqLeaveCardPartParams,
  HqSendCardToProjectsParams
} from '../../../../shared/rpc-contract/hq-card-to-project-params'
import { getHqCardParts } from '../../../hq-today/hq-card-to-project-registry'
import { assertOwnerCaller } from '../callers/rpc-caller-owner'
import { typedByOf } from '../callers/rpc-caller-typed-by'
import { defineMethod, type RpcContext } from '../core'

const OWNER_ONLY =
  'Only the owner sends a card to several projects, from HQ+ on the Mac or a phone.'

function ownerParts(context: RpcContext) {
  assertOwnerCaller(context, OWNER_ONLY)
  // Why past the shared check: it lets a device through while nobody can say whose it is. Only a phone
  // paired by this Mac's own code needs no account to be the owner's.
  const paired = context.caller?.kind === 'paired-device'
  const byOwnCode = context.clientKind === 'mobile' && !context.pairedThroughComputer
  if (paired && !byOwnCode) {
    const typedBy = typedByOf(context)
    if (typedBy?.by !== 'device' || typedBy.own !== true) {
      throw new Error(`${OWNER_ONLY} Orca cannot tell now whose device this is.`)
    }
  }
  const parts = getHqCardParts()
  if (!parts) {
    throw new Error('HQ+ is still starting; nothing was sent. Try again in a moment.')
  }
  return parts
}

export const HQ_CARD_PARTS_METHODS = [
  defineMethod({
    name: 'hq.sendCardToProjects',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSendCardToProjectsParams,
    handler: async ({ slugs, ...chosen }, context) => ownerParts(context).send(slugs, chosen)
  }),
  defineMethod({
    name: 'hq.cardParts',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqCardPartsParams,
    handler: async (chosen, context) => ownerParts(context).check(chosen)
  }),
  defineMethod({
    name: 'hq.leaveCardPart',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqLeaveCardPartParams,
    handler: async ({ slug, ...chosen }, context) => ownerParts(context).leave(slug, chosen)
  })
]
