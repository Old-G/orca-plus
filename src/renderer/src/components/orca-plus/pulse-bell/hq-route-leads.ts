// Custom build (hq-route-leads): the open leads of the chosen project's work, whichever checkout their
// tab lives in — the Board's own placement, so Router offers the lead the Board shows under it.
import {
  hqChatRoleLeads,
  hqStripRoleLabel,
  type HqChatRole
} from '../../../../../shared/hq-chat-role'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqSessionsResult } from '../../../../../shared/hq-sessions'
import { translate } from '@/i18n/i18n'
import { hqChatLeadRoleByName, type HqChatItem } from '../hq/hq-chat-list'
import { hqPlusBoardProjects } from '../hq-plus/hq-plus-board-projects'
import type { HqPlusWorkRun } from '../hq-plus/hq-plus-work-view'
import type { HqRouteChat } from './hq-route-targets'

type LeadInputs = {
  repoId: string | null
  items: readonly HqChatItem[]
  sessions: HqSessionsResult | null
  chatLinks: HqChatLinksResult | null
  repos: readonly { id: string; displayName: string }[]
  slugs: ReadonlyMap<string, string>
  hqRepoId?: string
}

/** Open chats with a lead or sub-lead role that the Board places under `repoId`, the newest first. */
export function hqRouteLeads({
  repoId,
  items,
  sessions,
  chatLinks,
  repos,
  slugs,
  hqRepoId
}: LeadInputs): HqRouteChat[] {
  if (!repoId) {
    return []
  }
  const live = new Map((sessions?.sessions ?? []).map((session) => [session.sessionId, session]))
  const plans = new Map(
    (chatLinks?.leadTitles ?? []).flatMap((plan) =>
      live.get(plan.sessionId)?.workspace === plan.workspace
        ? [[plan.sessionId, plan] as const]
        : []
    )
  )
  const roleOf = (item: HqChatItem & { kind: 'chat' }): HqChatRole | null =>
    plans.get(item.tab.entityId) && !plans.get(item.tab.entityId)?.displayOnly
      ? 'lead'
      : (live.get(item.tab.entityId)?.role ?? hqChatLeadRoleByName(item))
  const leads = items.flatMap((item) =>
    item.kind === 'chat' && item.tab.entityId && hqChatRoleLeads(roleOf(item))
      ? [{ item, role: roleOf(item) }]
      : []
  )
  const roleBySession = new Map(leads.map(({ item, role }) => [item.key, role]))
  const runs: HqPlusWorkRun[] = leads.map(({ item }) => ({
    key: `lead:${item.key}`,
    lead: item,
    leadSession: null,
    hub: item,
    rows: [{ item, depth: 0, children: 0, earlier: false, startedBy: null }],
    counts: { chats: 1, projects: 1, working: 0, needsYou: 0 }
  }))
  // Why (Codex 21.12 r3 P2): the picker offers a part repo too; picked itself, it keeps its own leads.
  const pickedSlug = (
    slugs.get(repoId) ?? repos.find((repo) => repo.id === repoId)?.displayName
  )?.toLowerCase()
  const parts = Object.fromEntries(
    Object.entries(chatLinks?.projectParts ?? {}).filter(
      ([part]) => part.toLowerCase() !== pickedSlug
    )
  )
  const project = hqPlusBoardProjects({
    repos,
    hqRepoId,
    aliases: chatLinks?.projectAliases,
    parts,
    slugs,
    labels: chatLinks?.projectLabels,
    plans,
    sessions: new Map(
      [...live].map(([id, session]) => [id, { project: session.project, name: session.name }])
    ),
    runs,
    room: null,
    roomOfRepo: new Map()
  }).find((entry) => entry.repoId === repoId)
  return (project?.runs ?? [])
    .flatMap((run) => (run.hub?.kind === 'chat' ? [run.hub] : []))
    .map((item): HqRouteChat => {
      const sessionId = item.kind === 'chat' ? item.tab.entityId : ''
      const plan = plans.get(sessionId)
      const name = hqStripRoleLabel(
        plan?.title ??
          live.get(sessionId)?.name ??
          (item.kind === 'chat' ? item.tab.label : '') ??
          ''
      ).trim()
      const work = plan?.label || name || item.projectName
      const parts = [
        work,
        roleBySession.get(item.key) === 'sublead'
          ? translate('auto.hqRoute.subLead', 'sub-lead')
          : translate('auto.hqRoute.lead', 'lead'),
        project?.name ?? '',
        ...(item.repoId === repoId
          ? []
          : [translate('auto.hqRoute.openIn', 'open in {{where}}', { where: item.projectName })])
      ]
      return {
        sessionId,
        worktreeId: item.worktreeId,
        title: parts.filter(Boolean).join(' · '),
        lastAt: item.kind === 'chat' ? (item.tab.lastFocusedAt ?? item.tab.createdAt) : 0
      }
    })
    .sort((a, b) => b.lastAt - a.lastAt)
}
