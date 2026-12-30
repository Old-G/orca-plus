import { protectIncoming } from '../../../hq-today/hq-incoming-hold'
import { HQ_INTAKE_KIND, readHqIntake } from '../../../../shared/hq-slack-intake'
import { sameIntakeUpdate } from '../../../hq-today/hq-intake-close-route'
import { defineMethod } from '../core'
import { getHqProjectPagesService } from '../../../hq-project-pages/hq-project-pages-service'
import { listHqProjectPages } from '../../../hq-project-pages/hq-project-pages'
import { ensureHqPersonAliases } from '../../../hq-today/hq-people-aliases'
import { hqWaitingProject } from '../../../hq-today/hq-waiting-project'
import {
  isOwnPulseWakeChat,
  pulseWakeNotOwn,
  pulseWakeUnknown,
  resolvePulseWakeChat
} from '../../../orca-plus/pulse/pulse-wake'
import {
  PulseAddDraftParams,
  PulseAddInboxItemParams,
  PulseAddWaitingParams,
  PulseUpdateWaitingParams,
  PulseCloseWaitingParams,
  PulseReopenWaitingParams,
  PulseEventsParams,
  PulseFeedParams,
  PulseGetWorkParams,
  PulseInboxItemRef,
  PulseListDecisionsParams,
  PulseListDraftsParams,
  PulseListInboxParams,
  PulseListPeopleParams,
  PulseListWaitingsParams,
  PulseLogDecisionParams,
  PulseUpsertPersonParams
} from '../../../../shared/rpc-contract/pulse-params'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../shared/outgoing-approval/outgoing-approval-bell'
import { eventForAgents } from '../../../../shared/outgoing-approval/outgoing-undelivered-answer'
import { HQ_WAITING_REPLY_KIND } from '../../../../shared/hq-waiting-reply-bell'
import { withoutUnsentPermissionWords } from '../../../../shared/pulse-permission'

// Custom build (pulse): records behind Orca+'s headquarters views. No method here approves a
// draft or reports its delivery — see pulse-params.ts.
export const PULSE_METHODS = [
  defineMethod({
    name: 'pulse.snapshot',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => {
      await ensureHqPersonAliases()
      const snapshot = await runtime.pulseSnapshotOffMain()
      return { ...snapshot, decisions: snapshot.decisions.map(withoutUnsentPermissionWords) }
    }
  }),
  defineMethod({
    name: 'pulse.events',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseEventsParams,
    handler: async (params, { runtime }) => {
      const { events, latestSeq } = runtime.pulseEvents(params.afterSeq, params.limit)
      return { events: events.map(eventForAgents), latestSeq }
    }
  }),
  defineMethod({
    name: 'pulse.feed',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseFeedParams,
    handler: async (params, { runtime }) => runtime.pulseFeed(params)
  }),
  defineMethod({
    name: 'pulse.upsertPerson',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseUpsertPersonParams,
    handler: async (params, { runtime }) => {
      await ensureHqPersonAliases()
      return runtime.pulseUpsertPerson(params)
    }
  }),
  defineMethod({
    name: 'pulse.listPeople',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseListPeopleParams,
    handler: async (params, { runtime }) => {
      await ensureHqPersonAliases()
      return runtime.pulseListPeople(params?.query)
    }
  }),
  defineMethod({
    name: 'pulse.addWaiting',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseAddWaitingParams,
    handler: async ({ wake, ...input }, { runtime }) => {
      // Custom build (pulse-wake, C2): --wake names the chat the answer brings back; it is the waiting chat.
      const woken =
        wake === undefined
          ? undefined
          : resolvePulseWakeChat(wake, {
              isChat: (sessionId) =>
                Boolean(
                  runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(sessionId) ??
                  runtime.pulseGetSession(sessionId)
                ),
              byAddress: (address) => runtime.pulseListSessionsByAddress(address),
              liveOf: (sessionId) => runtime.pulseLiveSessionOf(sessionId)
            })
      if (woken === null) {
        throw new Error(pulseWakeUnknown(wake ?? ''))
      }
      // Security (S1): only the chat recording the waiting, or its handoff chain, may be the one woken.
      if (
        woken !== undefined &&
        !isOwnPulseWakeChat(woken, input.agentSessionId, (id) => runtime.pulseLiveSessionOf(id))
      ) {
        throw new Error(pulseWakeNotOwn(wake ?? ''))
      }
      const params = woken ? { ...input, agentSessionId: woken, paneKey: undefined } : input
      // Custom build (hq-waiting-replies): only a chat this host knows may receive the answer later.
      const record = params.agentSessionId
        ? runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(params.agentSessionId)
        : undefined
      if (woken && !record) {
        throw new Error(pulseWakeUnknown(wake ?? ''))
      }
      // Custom build (hq-waiting-project, plan 20.6): the project as HQ spells it, else the chat's (С10).
      const hqPath = getHqProjectPagesService()?.settings().hqPath
      const slugs = hqPath
        ? (await listHqProjectPages(hqPath).catch(() => [])).map((page) => page.slug)
        : []
      const chatProject = params.agentSessionId
        ? (runtime.pulseGetSession(params.agentSessionId)?.project ?? null)
        : null
      return runtime.pulseAddWaiting({
        ...params,
        project: hqWaitingProject(params.project, chatProject, slugs),
        agentSessionId: record ? params.agentSessionId : null,
        worktreeId: record?.location.workspaceId ?? null,
        wake: Boolean(woken)
      })
    }
  }),
  defineMethod({
    // Custom build (hq-notes-dedup)
    name: 'pulse.updateWaiting',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseUpdateWaitingParams,
    handler: async ({ id, ...patch }, { runtime }) => runtime.pulseUpdateWaiting(id, patch)
  }),
  defineMethod({
    name: 'pulse.closeWaiting',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseCloseWaitingParams,
    handler: async (params, { runtime }) =>
      runtime.pulseCloseWaiting(params.id, params.status, params.resolution)
  }),
  // Custom build (hq-plus-round6): the evening check's «Undo closes».
  defineMethod({
    name: 'pulse.reopenWaiting',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseReopenWaitingParams,
    handler: async (params, { runtime }) => runtime.pulseReopenWaiting(params.id)
  }),
  defineMethod({
    name: 'pulse.listWaitings',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseListWaitingsParams,
    handler: async (params, { runtime }) => runtime.pulseListWaitings(params ?? {})
  }),
  defineMethod({
    name: 'pulse.addDraft',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseAddDraftParams,
    handler: async (params, { runtime }) => runtime.pulseAddDraft(params)
  }),
  defineMethod({
    name: 'pulse.getWork',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseGetWorkParams,
    handler: async (params, { runtime }) => runtime.pulseGetWork(params.key)
  }),
  defineMethod({
    // Custom build (hx-work-mirror): the work cards, read-only.
    name: 'pulse.listWorks',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.pulseListWorks()
  }),
  defineMethod({
    name: 'pulse.listDrafts',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseListDraftsParams,
    handler: async (params, { runtime }) => runtime.pulseReadDrafts(params?.status)
  }),
  defineMethod({
    name: 'pulse.logDecision',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseLogDecisionParams,
    handler: async (params, { runtime }) => runtime.pulseLogDecision(params)
  }),
  defineMethod({
    name: 'pulse.listDecisions',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseListDecisionsParams,
    handler: async (params, { runtime }) =>
      runtime.pulseListDecisions(params?.limit).map(withoutUnsentPermissionWords)
  }),
  defineMethod({
    name: 'pulse.addInboxItem',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseAddInboxItemParams,
    handler: async (params, { runtime }) => {
      // Why: an approval card's text is what the owner approves, and agents call this RPC; only the gate raises one.
      if (params.kind === OUTGOING_APPROVAL_BELL_KIND) {
        throw new Error('Approval cards come only from the outgoing gate.')
      }
      // Why: these cards hand someone's words to a chat on one click; only Orca+'s own Slack read raises them.
      if (params.kind === HQ_INTAKE_KIND || params.kind === HQ_WAITING_REPLY_KIND) {
        throw new Error('Slack message cards come only from Orca+ reading Slack.')
      }
      return runtime.pulseAddInboxItem(params)
    }
  }),
  defineMethod({
    name: 'pulse.listInbox',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseListInboxParams,
    handler: async (params, { runtime }) => {
      if (params?.id !== undefined) {
        const item = runtime.pulseGetSeenInboxItem(params.id)
        return item ? [item] : []
      }
      return runtime.pulseReadInbox(params?.includeDone, {
        kind: params?.kind,
        since: params?.since
      })
    }
  }),
  defineMethod({
    name: 'pulse.markInboxRead',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseInboxItemRef,
    handler: async (params, { runtime }) =>
      runtime.pulseMarkInboxRead(params.id, params.confirmedRef)
  }),
  defineMethod({
    name: 'pulse.markInboxDone',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: PulseInboxItemRef,
    handler: async (params, { runtime }) => {
      // Why: closing an approval card over RPC would hide a held call without deciding it.
      const item = runtime.pulseGetInboxItem(params.id) ?? undefined
      if (protectIncoming(item) || item?.kind === OUTGOING_APPROVAL_BELL_KIND) {
        throw new Error('Approval cards close only when the owner decides them in Orca+.')
      }
      if (
        item?.kind === HQ_INTAKE_KIND &&
        !sameIntakeUpdate(readHqIntake(item.refId), readHqIntake(params.confirmedRef ?? null))
      ) {
        throw new Error('The request changed. Refresh the card before closing it.')
      }
      return runtime.pulseMarkSeenInboxDone(params.id, params.action, params.confirmedRef)
    }
  })
]
