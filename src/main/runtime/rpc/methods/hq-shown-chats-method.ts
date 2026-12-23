// Custom build (chat-kept-while-shown, web): `hqProjects.shownChats` — the chats a paired web
// client shows, so HQ cleanup leaves them open. Its own file: hq-projects.ts is past its budget.
import { defineMethod } from '../core'
import { HqShownChatsParams } from '../../../../shared/rpc-contract/hq-projects-params'
import { HQ_WEB_SHOWN_TTL_MS, hqShownChats } from '../../../hq-sessions/hq-shown-chats'

export const HQ_SHOWN_CHATS_METHODS = [
  defineMethod({
    name: 'hqProjects.shownChats',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqShownChatsParams,
    handler: async (params, { connectionId, clientId }) => {
      const viewer = `web:${connectionId ?? clientId ?? 'unknown'}`
      hqShownChats.focus(viewer, params.focused === true)
      hqShownChats.report(viewer, params.tabIds, Date.now() + HQ_WEB_SHOWN_TTL_MS)
      return { ok: true as const }
    }
  })
] as const
