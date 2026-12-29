// Custom build (hq-plus-phone): what HQ+ on the phone needs of the Mac beyond the desktop's own
// reads — «Write to HQ» goes to the Ask HQ chat in the Orca+ window, where that chat lives.
import { assertOwnerPress } from '../callers/rpc-caller-owner'
import { defineMethod } from '../core'
import {
  HqAskOnDesktopParams,
  HqPressCardParams
} from '../../../../shared/rpc-contract/hq-projects-params'
import { admitPhoneSend } from '../../../orca-plus/outgoing-approval/board-review'
import { runHqAskOnDesktop, runHqCardPressOnDesktop } from '../../../hq-today/hq-request-on-desktop'

export const HQ_PLUS_PHONE_METHODS = [
  defineMethod({
    name: 'hqProjects.askHqOnDesktop',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqAskOnDesktopParams,
    handler: async (params, context) => {
      const { holds } = assertOwnerPress(context)
      return runHqAskOnDesktop(params.text, holds)
    }
  }),
  // Custom build (hq-phone-press): Send via HQ, To chat and Fix now, as on the Mac's card.
  defineMethod({
    name: 'hqProjects.pressCardOnDesktop',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqPressCardParams,
    handler: async (params, context) => {
      const { holds } = assertOwnerPress(context)
      if (params.press !== 'send') {
        return runHqCardPressOnDesktop(params.card, { act: params.press }, holds)
      }
      const { draftId, card } = params
      const admitted = admitPhoneSend(context, params)
      return admitted.ok
        ? runHqCardPressOnDesktop(
            card,
            { act: 'send', draftId, title: admitted.title, body: admitted.body },
            holds,
            admitted.phone
          )
        : admitted
    }
  })
]
