// Custom build (hq-send-to-project): the phone's way to the send the window makes over IPC.
import {
  HqProjectLeadStatesParams,
  HqSendCardToProjectParams
} from '../../../../shared/rpc-contract/hq-card-to-project-params'
import { getHqCardToProject } from '../../../hq-today/hq-card-to-project-registry'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod } from '../core'

function ownerActions(context: Parameters<typeof isPersonRpcCaller>[0]) {
  // Why: the press is the owner's word, which passes a lead's mode; the CLI and chats have no such word.
  if (!isPersonRpcCaller(context)) {
    throw new Error('Only the owner sends a card to a project, from HQ+ on the Mac or the phone.')
  }
  const actions = getHqCardToProject()
  if (!actions) {
    throw new Error('HQ+ is still starting; nothing was sent. Try again in a moment.')
  }
  return actions
}

export const HQ_CARD_TO_PROJECT_METHODS = [
  defineMethod({
    name: 'hq.sendCardToProject',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSendCardToProjectParams,
    handler: async ({ slug, ...chosen }, context) => ownerActions(context).send(slug, chosen)
  }),
  defineMethod({
    name: 'hq.projectLeadStates',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqProjectLeadStatesParams,
    handler: async ({ slugs, ...chosen }, context) => ownerActions(context).states(slugs, chosen)
  })
]
