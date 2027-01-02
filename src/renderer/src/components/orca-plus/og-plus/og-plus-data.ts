import type { RouterTarget } from '../hq-plus/hq-router-visit'
import type { OgWork } from './og-plus-work'
import { getIntlLocale } from '@/i18n/i18n'
import { hqPlusFeedRows } from '../../../../../shared/hq-plus-conversations'
import { hqPlusInRoom } from '../../../../../shared/hq-plus-feed-filter'
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../../../../shared/hq-journal'
import { parseHqPlusReport } from '../../../../../shared/hq-plus-screen'
import { hqPlusChatTree } from '../hq-plus/hq-plus-chat-tree'
import { HQ_PLUS_ANY_ROOM } from '../../../../../shared/hq-plus-log'
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusRoomOfProject, hqPlusRoomOfRepo } from '../hq-plus/hq-plus-board-rooms'
import {
  hqPlusRouterCards,
  hqPlusRouterSendsTo,
  hqPlusRouterWhyLine
} from '../hq-plus/hq-plus-router'
import type { HqPlusData } from '../hq-plus/use-hq-plus-data'

export type OgRow = {
  id: string
  project: string | null
  title: string
  badge: string
  at: number
  body?: string | null
  address?: string | null
  why?: string | null
  chat?: Extract<HqChatItem, { kind: 'chat' }>
  routeTarget?: RouterTarget
  inboxId?: string
  noteId?: string
  related?: OgRow[]
  works?: OgWork[]
  reviews?: { key: string; title: string; evidence: string | null }[]
  counts?: Record<string, number>
  questions?: string[]
  helpers?: OgRow[]
  next?: string | null
  userMessage?: string
  agentMessage?: string
}

type Source = Pick<HqPlusData, 'feed' | 'people' | 'waits' | 'sessions' | 'stats'> &
  Partial<Pick<HqPlusData, 'chatLinks'>>
const states = { needs: 'Нужен ответ', working: 'В работе', done: 'Готово', quiet: 'Открыт' }
const latest = (a: OgRow, b: OgRow) => b.at - a.at
const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join('\n\n')

function groupChats(rows: OgRow[], links: Source['chatLinks']) {
  if (!links?.links.length) {
    return rows
  }
  const byItem = new Map(rows.flatMap((row) => (row.chat ? [[row.chat, row] as const] : [])))
  const folded = new Set<OgRow>()
  const tree = hqPlusChatTree([...byItem.keys()], links)
  let parent: OgRow | undefined
  for (const { item, depth, earlier } of tree) {
    if (item.kind !== 'chat' || earlier) {
      continue
    }
    const row = byItem.get(item)
    if (!depth) {
      parent = row
    } else if (row && parent && row.project === parent.project) {
      const helpers = (parent.helpers ??= [])
      helpers.push(row)
      folded.add(row)
    }
  }
  return rows.filter((row) => !folded.has(row))
}

export function ogRows(
  data: Source,
  items: HqChatItem[],
  spaces: HqSpace[],
  room: string | null,
  manual: boolean,
  pages: HqProjectPage[] = []
) {
  const { feed, waits, people, sessions, stats } = data
  const byProject = hqPlusRoomOfProject(spaces, stats?.activity ?? [])
  const byRepo = hqPlusRoomOfRepo(pages, spaces, byProject)
  const slug = new Map(pages.map((p) => [p.repoId, p.slug]))
  const visible = (project: string | null, repo?: string | null) =>
    !room || ((repo && byRepo.get(repo)) || (project && byProject.get(project))) === room
  const live = new Map(sessions?.sessions.map((s) => [s.sessionId, s]))
  const reports = new Map<string, HqJournalEntry>()
  for (const entry of feed?.entries ?? []) {
    if (
      entry.kind !== HQ_JOURNAL_KIND.chatReport ||
      !entry.sessionId ||
      (room && room !== entry.workspace)
    ) {
      continue
    }
    const prior = reports.get(entry.sessionId)
    if (!prior || entry.at > prior.at) {
      reports.set(entry.sessionId, entry)
    }
  }
  const open: OgRow[] = []
  const bySession = new Map<string, OgRow>()
  for (const item of items) {
    if (
      item.kind !== 'chat' ||
      item.hostKind !== 'local' ||
      (item.tab.executionHostId ?? 'local') !== 'local' ||
      (item.card?.executionHostId ?? 'local') !== 'local'
    ) {
      continue
    }
    const { tab, card } = item
    const session = live.get(tab.entityId)
    const match = session?.worktreeId === item.worktreeId ? session : null
    const project = slug.get(item.repoId) || match?.project || item.projectName
    if (!visible(project, item.repoId) || (match && (!match.tabOpen || match.state === 'closed'))) {
      continue
    }
    const report = reports.get(tab.entityId)
    const explicit =
      report?.source === HQ_JOURNAL_REPORT_SOURCE ? parseHqPlusReport(report.body) : null
    const agentMessage =
      card?.lastAgentMessage ||
      (report?.source === 'chat-finished' ? report.body : null) ||
      undefined
    const next =
      card?.askSummary ||
      (report?.status === 'open' && explicit?.ask) ||
      explicit?.next ||
      match?.statusLine?.text
    const row: OgRow = {
      id: item.key,
      next,
      agentMessage,
      userMessage: card?.lastUserMessage,
      project,
      chat: item,
      at: match?.lastActivityAt ?? item.sortAt,
      title: tab.customLabel || match?.name || card?.conversationName || tab.label,
      badge: states[item.group],
      address: match?.address,
      body: next || agentMessage || card?.lastUserMessage || card?.task
    }
    bySession.set(tab.entityId, row)
    open.push(row)
  }
  const chats = groupChats(open.sort(latest), data.chatLinks)
  const names = new Map(people.map((p) => [p.id, p.name]))
  const waiting: OgRow[] = []
  const promises: OgRow[] = []
  for (const w of waits) {
    if (w.status !== 'open' || !visible(w.project)) {
      continue
    }
    const list = w.direction === 'on-me' ? promises : waiting
    const chat = w.agentSessionId ? bySession.get(w.agentSessionId) : null
    if (chat && (!w.worktreeId || w.worktreeId === chat.chat?.worktreeId)) {
      if (!chat.next && w.nextAction) {
        chat.next = w.nextAction
        chat.body = w.nextAction
      }
      chat.questions = [...(chat.questions ?? []), w.title]
    }
    list.push({
      id: w.id,
      noteId: w.id,
      project: w.project,
      title: w.title,
      at: w.createdAt,
      badge: names.get(w.personId ?? '') || w.source,
      body: join(
        w.detail,
        w.reply,
        w.nextAction,
        w.dueAt ? `Срок · ${new Date(w.dueAt).toLocaleDateString(getIntlLocale())}` : null
      )
    })
  }
  const router: OgRow[] = []
  const routes = hqPlusRouterCards(feed?.inbox ?? [], manual)
  const routed = new Set(routes.map((entry) => entry.item.id))
  for (const entry of routes) {
    const { item } = entry
    const intake = 'intake' in entry ? entry.intake : null
    const reply = 'reply' in entry ? entry.reply : null
    const delivered = intake?.taken ?? intake?.sent
    const route = intake?.route
    const fresh = intake?.newMark || route?.target === 'new' || intake?.noChat
    const target =
      delivered?.chat ?? (intake ? !fresh && hqPlusRouterSendsTo(intake) : reply?.sessionId)
    const chat = target ? bySession.get(target) : null
    const project =
      slug.get(intake?.repoId ?? '') ||
      intake?.project ||
      reply?.project ||
      route?.project ||
      chat?.project ||
      null
    if (!visible(project, intake?.repoId)) {
      continue
    }
    const destination =
      delivered?.title ||
      chat?.title ||
      (target && (delivered ? delivered.chat : route?.targetTitle)) ||
      (intake?.noChat?.pick === 'hq' && 'Диспетчер HQ+') ||
      (fresh ? 'Новый чат' : 'Выбрать чат в HQ+')
    const { id, kind, refId, createdAt, title, body, engine } = item
    router.push({
      routeTarget: { id, kind, refId, createdAt, title, body, engine, room, project },
      id: item.id,
      at: item.createdAt,
      project,
      title: intake?.ask || intake?.summary || reply?.question || item.title,
      badge: intake?.deliveryPending
        ? 'Доставка'
        : delivered
          ? 'Уже в работе'
          : intake?.author || reply?.author || 'Router',
      body: intake?.text || reply?.reply || item.body,
      address: [
        chat?.project || intake?.noChat?.project?.name || route?.project || project,
        destination,
        chat?.address
      ]
        .filter(Boolean)
        .join(' → '),
      why: intake ? hqPlusRouterWhyLine(intake) || intake.noChat?.why : reply?.nextAction
    })
  }
  const decide: OgRow[] = []
  const history: OgRow[] = []
  for (const log of feed ? hqPlusFeedRows(feed, 0, { chatQuestions: 'card' }) : []) {
    const placed =
      log.room === HQ_PLUS_ANY_ROOM && log.project
        ? { ...log, room: byProject.get(log.project) ?? log.room }
        : log
    if (!hqPlusInRoom(placed, room)) {
      continue
    }
    const card = log.kind === 'card' ? log : null
    if (card?.inbox && routed.has(card.inbox.id)) {
      continue
    }
    const list = card?.open ? decide : history
    list.push({
      id: log.id,
      project: log.project,
      at: log.at,
      address: log.address,
      inboxId: card?.open ? card.inbox?.id : undefined,
      // A decision can repeat another draft's body without naming its draft id.
      title:
        log.kind === 'me'
          ? log.text
          : card?.type === 'approve'
            ? (card.entry?.title ?? card.inbox?.title ?? log.title)
            : log.title,
      badge: card?.type ?? (log.kind === 'me' ? 'Вы' : 'Журнал'),
      body: log.kind === 'me' ? null : log.body
    })
  }
  const decisions = new Set(decide)
  const asked = new Set(waiting)
  const promised = new Set(promises)
  const groups = new Map<string, OgRow[]>()
  for (const row of [...decide, ...chats, ...router, ...waiting, ...promises].sort(latest)) {
    if (!row.project) {
      continue
    }
    const key = row.project.toLowerCase()
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const projects: OgRow[] = Array.from(groups, ([id, related]) => {
    const first = related[0]
    const title = first.project ?? id
    const count = (rows: Set<OgRow>) => related.filter((r) => rows.has(r)).length
    const counts = {
      Чаты: related.filter((r) => r.chat).length,
      Ждём: count(asked),
      Обещал: count(promised),
      Решить: count(decisions)
    }
    return {
      id,
      project: title,
      title,
      at: first.at,
      related,
      counts,
      badge: `Решить · ${counts.Решить}`,
      body: `Чаты · ${counts.Чаты}   Ждём · ${counts.Ждём}   Обещал · ${counts.Обещал}`
    }
  })
  return {
    chats,
    projects,
    router,
    decide: decide.sort(latest),
    waiting: waiting.sort(latest),
    promises: promises.sort(latest),
    history: history.sort(latest)
  }
}
