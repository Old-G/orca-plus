import { assertOwnerPress } from '../callers/rpc-caller-owner'
import { defineMethod } from '../core'
import {
  HqBellActionOnDesktopParams,
  HqDraftTaskQuestionsParams,
  HqRequestOnDesktopParams,
  HqGitStateParams,
  HqProjectDiagramParams,
  HqReportDecisionsParams,
  HqReviewsParams,
  HqClickUpReplyParams,
  HqSlackDraftCreateParams,
  HqSlackDraftEditParams,
  HqSlackDraftRefParams,
  HqUpdateSettingsParams,
  HqVoiceIdeaParams,
  HqVoiceRewriteParams,
  HqWikiPageParams,
  HqPinnedSeenParams,
  HqPinnedCountsParams,
  HqSpaceKeyParams,
  HqPersonParams,
  HqRoomCreateParams,
  HqRoomUpdateParams,
  HqRoomRemoveParams
} from '../../../../shared/rpc-contract/hq-projects-params'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  buildHqPeopleRows,
  buildHqPersonCard,
  readHqPeopleFiles
} from '../../../hq-today/hq-people'
import { markHqPinnedSeen, readHqPinnedCounts } from '../../../hq-today/hq-pinned-counts'
import { listHqSpaces } from '../../../hq-today/hq-spaces'
import { addHqRoom } from '../../../hq-context/hq-room-add'
import {
  createHqRoomWithGroup,
  hqRoomGroupsOf,
  removeHqRoom,
  updateHqRoom
} from '../../../hq-context/hq-room-edit'
import { listHqSpaceKeys, setHqSpaceKey } from '../../../hq-today/hq-space-keys'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../shared/outgoing-approval/outgoing-approval-bell'
import { HQ_REPORT_BELL_KIND } from '../../../../shared/hq-reports'
import {
  runHqBellActionOnDesktop,
  runHqReportDecisionsOnDesktop,
  runHqRequestOnDesktop
} from '../../../hq-today/hq-request-on-desktop'
import { readHqChatList } from '../../../hq-today/hq-chat-list-snapshot'
import {
  getHqProjectPagesService,
  type HqProjectPagesService
} from '../../../hq-project-pages/hq-project-pages-service'

function service(): HqProjectPagesService {
  const provided = getHqProjectPagesService()
  if (!provided) {
    throw new Error('HQ is not available on this host.')
  }
  return provided
}

// Custom build (hq-people): the org matrix and person pages joined with the pulse's people.
export async function peopleSources(runtime: OrcaRuntimeService) {
  const hqPath = service().settings().hqPath
  return {
    files: hqPath ? await readHqPeopleFiles(hqPath) : { org: [], pages: [] },
    people: runtime.pulseListPeople(),
    waitings: runtime.pulseListWaitings({ status: 'open' })
  }
}

// Custom build (hq): the same reads desktop HQ makes over IPC, for the paired web client.
export const HQ_PROJECTS_METHODS = [
  defineMethod({
    name: 'hqProjects.list',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().list()
  }),
  defineMethod({
    name: 'hqProjects.wikiTree',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().wikiTree()
  }),
  defineMethod({
    name: 'hqProjects.wikiPage',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWikiPageParams,
    handler: async (params) => service().wikiPage(params.path)
  }),
  // Custom build (hq-progress-phone): the plan or report behind a Progress line; nothing outside runs/.
  defineMethod({
    name: 'hqProjects.runsPage',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqWikiPageParams,
    handler: async (params) => service().runsPage(params.path)
  }),
  // Custom build (hq-reports): the phone's Reports tab, and its decisions run in the Mac's window.
  defineMethod({
    name: 'hqProjects.reports',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().reports()
  }),
  // Custom build (hq-mobile-messenger): the phone's HQ chat list, as the desktop window built it.
  defineMethod({
    name: 'hqProjects.chatList',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => readHqChatList()
  }),
  // Custom build (hq-pinned-counts): the counts beside HQ's pinned items, and an item just opened.
  defineMethod({
    name: 'hqProjects.pinnedCounts',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqPinnedCountsParams,
    handler: async (params, { runtime }) =>
      readHqPinnedCounts(runtime, service(), Date.now(), params?.space)
  }),
  // Custom build (hq-spaces): the workspaces under the global HQ, with their projects.
  defineMethod({
    name: 'hqProjects.spaces',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => {
      const hqPath = service().settings().hqPath
      return { ok: true, spaces: hqPath ? await listHqSpaces(hqPath) : [] }
    }
  }),
  // Custom build (hq-people): HQ's People list, and one person's card.
  defineMethod({
    name: 'hqProjects.people',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => ({
      ok: true,
      people: buildHqPeopleRows(await peopleSources(runtime))
    })
  }),
  defineMethod({
    name: 'hqProjects.person',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqPersonParams,
    handler: async (params, { runtime }) => {
      const sources = await peopleSources(runtime)
      const row = buildHqPeopleRows(sources).find((entry) => entry.key === params.key)
      if (!row) {
        return { ok: false, error: 'No such person.' }
      }
      const decisions = runtime.pulseListDecisions(500)
      return { ok: true, ...buildHqPersonCard(row, { ...sources, decisions }) }
    }
  }),
  defineMethod({
    name: 'hqProjects.markPinnedSeen',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqPinnedSeenParams,
    handler: async (params) => markHqPinnedSeen(service(), params.id, Date.now())
  }),
  // Custom build (hq-space-keys): which workspaces keep their own tokens, and saving one — on the Mac only.
  // Custom build (hq-rooms): HQ+'s «+» and a room's menu — the room and its sidebar group together.
  defineMethod({
    name: 'hqProjects.roomCreate',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'settings-write',
    share: 'not-shared',
    params: HqRoomCreateParams,
    handler: async (params, { runtime }) => {
      const hqPath = service().settings().hqPath
      if (!hqPath) {
        throw new Error('HQ is not set up.')
      }
      return createHqRoomWithGroup(hqRoomGroupsOf(runtime), params, (groupId) =>
        addHqRoom(hqPath, { name: params.name, color: params.color, groupId })
      )
    }
  }),
  defineMethod({
    name: 'hqProjects.roomUpdate',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'settings-write',
    share: 'not-shared',
    params: HqRoomUpdateParams,
    handler: async (params, { runtime }) => {
      const hqPath = service().settings().hqPath
      if (!hqPath) {
        throw new Error('HQ is not set up.')
      }
      await updateHqRoom(hqRoomGroupsOf(runtime), hqPath, params.space, params)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'hqProjects.roomRemove',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'settings-write',
    share: 'not-shared',
    params: HqRoomRemoveParams,
    handler: async (params, { runtime }) => {
      const hqPath = service().settings().hqPath
      if (!hqPath) {
        throw new Error('HQ is not set up.')
      }
      return removeHqRoom(hqRoomGroupsOf(runtime), hqPath, params.space, new Date())
    }
  }),
  defineMethod({
    name: 'hqProjects.spaceKeys',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => listHqSpaceKeys()
  }),
  defineMethod({
    name: 'hqProjects.setSpaceKey',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'settings-write',
    share: 'not-shared',
    params: HqSpaceKeyParams,
    handler: async (params) => setHqSpaceKey(params.space, params.kind, params.value)
  }),
  defineMethod({
    name: 'hqProjects.reportDecisionsOnDesktop',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqReportDecisionsParams,
    handler: async (params, context) => {
      const { holds } = assertOwnerPress(context)
      // Why: the same lock as the report's card, whichever of the two is pressed first.
      const item = context.runtime
        .pulseListInbox(false, { kind: HQ_REPORT_BELL_KIND })
        .find((entry) => entry.refId === params.path)
      return runHqReportDecisionsOnDesktop(
        params.path,
        params.text,
        holds,
        item ? `inbox:${item.id}` : undefined
      )
    }
  }),
  defineMethod({
    name: 'hqProjects.projectDiagram',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqProjectDiagramParams,
    handler: async (params) => service().projectDiagram(params.repoId)
  }),
  defineMethod({
    name: 'hqProjects.reviews',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqReviewsParams,
    handler: async (params) => service().reviews(params?.refresh === true)
  }),
  defineMethod({
    name: 'hqProjects.gitState',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqGitStateParams,
    handler: async (params) => service().gitState(params.paths)
  }),
  defineMethod({
    name: 'hqProjects.map',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().map()
  }),
  defineMethod({
    name: 'hqProjects.draftTaskQuestions',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqDraftTaskQuestionsParams,
    handler: async (params) => service().draftTaskQuestions(params)
  }),
  // Custom build (hq-voice-prompts): the phone's dictation, rewritten and filed by the Mac.
  defineMethod({
    name: 'hqProjects.voiceRewrite',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqVoiceRewriteParams,
    handler: async (params) => service().voiceRewrite(params)
  }),
  defineMethod({
    name: 'hqProjects.saveIdea',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqVoiceIdeaParams,
    handler: async (params) => service().saveIdea(params.text)
  }),
  defineMethod({
    name: 'hqProjects.createVoiceTask',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqVoiceIdeaParams,
    handler: async (params, context) => {
      assertOwnerPress(context)
      return service().createVoiceTask(params.text)
    }
  }),
  defineMethod({
    name: 'hqProjects.slackDrafts',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().slackDrafts()
  }),
  defineMethod({
    name: 'hqProjects.rejectSlackDraft',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftRefParams,
    handler: async (params) => service().rejectSlackDraft(params.id)
  }),
  defineMethod({
    name: 'hqProjects.createSlackDraftTask',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftCreateParams,
    handler: async (params, context) => {
      assertOwnerPress(context)
      return service().createSlackDraftTask(params)
    }
  }),
  defineMethod({
    name: 'hqProjects.answerSlackDraft',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftRefParams,
    handler: async (params) => service().answerSlackDraft(params.id)
  }),
  defineMethod({
    name: 'hqProjects.editSlackDraft',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftEditParams,
    handler: async (params) => service().editSlackDraft(params)
  }),
  defineMethod({
    name: 'hqProjects.takeSlackDraft',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftRefParams,
    handler: async (params) => service().takeSlackDraft(params.id)
  }),
  defineMethod({
    name: 'hqProjects.restoreSlackDraft',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftRefParams,
    handler: async (params) => service().restoreSlackDraft(params.id)
  }),
  defineMethod({
    name: 'hqProjects.runRequestOnDesktop',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqRequestOnDesktopParams,
    handler: async (params, context) => {
      const { holds } = assertOwnerPress(context)
      return runHqRequestOnDesktop(params.id, params.action, holds)
    }
  }),
  defineMethod({
    name: 'hqProjects.runBellActionOnDesktop',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqBellActionOnDesktopParams,
    handler: async (params, context) => {
      const { holds } = assertOwnerPress(context)
      const item = context.runtime.pulseGetInboxItem(params.itemId)
      if (!item) {
        return { ok: false, error: 'This bell item is gone.' }
      }
      // Why: approving what goes out in the owner's name stays on the Mac (owner, 16.10).
      if (item.kind === OUTGOING_APPROVAL_BELL_KIND) {
        return { ok: false, error: 'Approve this on your Mac.' }
      }
      return runHqBellActionOnDesktop(item.id, params.actionId, holds)
    }
  }),
  defineMethod({
    name: 'hqProjects.draftClickUpReply',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqSlackDraftRefParams,
    handler: async (params) => service().draftClickUpReply(params.id)
  }),
  defineMethod({
    name: 'hqProjects.sendClickUpReply',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqClickUpReplyParams,
    handler: async (params, context) => {
      assertOwnerPress(context)
      return service().sendClickUpReply(params)
    }
  }),
  defineMethod({
    name: 'hqProjects.settings',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => service().settings()
  }),
  defineMethod({
    name: 'hqProjects.updateSettings',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'settings-write',
    share: 'not-shared',
    params: HqUpdateSettingsParams,
    handler: async (params) => service().updateSettings(params)
  })
]
