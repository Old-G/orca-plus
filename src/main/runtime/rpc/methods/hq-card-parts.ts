// Custom build (hq-send-to-project): a card sent to several projects, from the phone: who has it, a repeat to
// the one without, and leaving a project out.
import {
  HqCardPartsParams,
  HqLeaveCardPartParams,
  HqSendCardToProjectsParams
} from '../../../../shared/rpc-contract/hq-card-to-project-params'
import { getHqCardParts } from '../../../hq-today/hq-card-to-project-registry'
import { assertOwnerCaller } from '../callers/rpc-caller-owner'
import { defineMethod, type RpcContext } from '../core'

const OWNER_ONLY =
  'Only the owner sends a card to several projects, from HQ+ on the Mac or a phone.'

function ownerParts(context: RpcContext) {
  const { holds } = assertOwnerCaller(context, OWNER_ONLY)
  const parts = getHqCardParts()
  if (!parts) {
    throw new Error('HQ+ is still starting; nothing was sent. Try again in a moment.')
  }
  return { parts, holds }
}

export const HQ_CARD_PARTS_METHODS = [
  defineMethod({
    name: 'hq.sendCardToProjects',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSendCardToProjectsParams,
    handler: async ({ slugs, ...chosen }, context) => {
      const { parts, holds } = ownerParts(context)
      return parts.send(slugs, chosen, holds)
    }
  }),
  defineMethod({
    name: 'hq.cardParts',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqCardPartsParams,
    handler: async (chosen, context) => ownerParts(context).parts.check(chosen)
  }),
  defineMethod({
    name: 'hq.leaveCardPart',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqLeaveCardPartParams,
    handler: async ({ slug, ...chosen }, context) => ownerParts(context).parts.leave(slug, chosen)
  })
]
