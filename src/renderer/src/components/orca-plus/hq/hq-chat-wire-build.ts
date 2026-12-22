// Custom build (hq-mobile-messenger): the desktop's HQ chat list, slimmed for the phone, in the
// sections HQ's messenger shows them.
import type { HqChatWireItem } from '../../../../../shared/hq-chat-wire'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { resolveAgentSessionTabTitle } from '../../tab-bar/model/tab-bar-item-model'
import type { HqActiveProject } from './hq-active-projects'
import { hqChatSessionId } from './hq-chat-cleanup'
import type { HqChatItem } from './hq-chat-list'

const PREVIEW_MAX = 400

function title(item: HqChatItem, generatedTitles: boolean): string {
  if (item.kind === 'chat') {
    return resolveAgentSessionTabTitle(item.tab, null, generatedTitles)
  }
  return item.card.conversationName ?? formatAgentTypeLabel(item.agentType)
}

function preview(item: HqChatItem): string {
  const card = item.card
  if (item.group === 'needs') {
    return card?.askSummary ?? 'Waiting for you'
  }
  return card?.lastAgentMessage ?? card?.lastUserMessage ?? (card?.task || item.worktreeName)
}

function paneKey(item: HqChatItem): string | null {
  if (item.kind === 'chat' && item.tab.entityId) {
    return chatPaneKey(item.tab.entityId)
  }
  return item.card?.paneKey ?? null
}

export function buildHqChatWire(
  groups: { needs: HqChatItem[]; working: HqChatItem[]; done: HqChatItem[]; quiet: HqChatItem[] },
  active: readonly HqActiveProject[],
  colorFor: (projectId: string) => string,
  generatedTitles: boolean,
  /** Custom build (hq-lead-always-shown): the open leads, flagged so the phone's map keeps them. */
  isLead: (item: HqChatItem) => boolean = () => false,
  /** Custom build (lead-summary-pin): the summary a lead's card keeps, by the chat's session. */
  leadSummaryOf: (sessionId: string) => LeadSummary | undefined = () => undefined
): HqChatWireItem[] {
  const summaryOf = (sessionId: string | null): Pick<HqChatWireItem, 'leadSummary'> => {
    const summary = sessionId ? leadSummaryOf(sessionId) : undefined
    return summary
      ? {
          leadSummary: {
            text: summary.text.slice(0, PREVIEW_MAX),
            ...(summary.newer
              ? {
                  newer: { text: summary.newer.text.slice(0, PREVIEW_MAX), at: summary.newer.at }
                }
              : {})
          }
        }
      : {}
  }
  const wire = (item: HqChatItem, group: HqChatWireItem['group']): HqChatWireItem => ({
    key: item.key,
    group,
    worktreeId: item.worktreeId,
    paneKey: paneKey(item),
    executionHostId:
      (item.kind === 'chat' ? item.tab.executionHostId : null) ??
      item.card?.executionHostId ??
      null,
    projectName: item.projectName,
    repoId: item.repoId,
    worktreeName: item.worktreeName,
    title: title(item, generatedTitles).slice(0, 300),
    preview: preview(item).replace(/\s+/g, ' ').trim().slice(0, PREVIEW_MAX),
    agentType: item.agentType,
    unseen: item.card?.unseen === true,
    sortAt: item.sortAt,
    color: colorFor(item.repoId),
    sessionId: item.kind === 'chat' ? item.tab.entityId || hqChatSessionId(item.tab.id) : null,
    placedAt: item.placedAt,
    ...(isLead(item) ? { lead: true } : {}),
    ...summaryOf(item.kind === 'chat' ? item.tab.entityId || null : null)
  })
  return [
    ...groups.needs.map((item) => wire(item, 'needs')),
    ...groups.working.map((item) => wire(item, 'working')),
    ...groups.done.map((item) => wire(item, 'done')),
    ...active.flatMap((project) => project.items.map((item) => wire(item, 'active'))),
    ...groups.quiet.slice(0, 60).map((item) => wire(item, 'quiet'))
  ]
}
