import type { HeadquartersCard } from '../../shared/hq-headquarters'
import { routerRepo } from './hq-router-scope'
import { incomingHash } from './hq-incoming-hold'
import type { IncomingInput } from './hq-incoming-input'
import {
  newWorkspace,
  routeStamp,
  type IncomingRoute,
  type IncomingHost
} from './hq-incoming-scope'
import type { HqRouterScope } from './hq-router-scope'
type Memory = {
  work?: HeadquartersCard
  ambiguous: boolean
  routes: IncomingRoute[]
  suggested: string | null
  conflicts: string[]
  basis: string
}
export function reviewMemory(
  host: IncomingHost,
  input: IncomingInput,
  scope: HqRouterScope
): Memory {
  const { runtime } = host
  const cards = runtime
    .pulseHeadquarters(scope.room)
    .cards.filter((c) => c.room === scope.room && !c.connectors?.length)
  const question = input.answer?.waitingId
  const exact = input.address?.sessionId
  const owned = question
    ? cards.filter((c) => c.questions.some((q) => q.id === question && q.pending))
    : []
  const conflicts: string[] = []
  const eligible = cards.filter(
    (c) =>
      !c.review &&
      !c.closed &&
      !['done', 'dormant'].includes(c.state) &&
      !c.result?.stale &&
      c.result?.phase !== 'declined'
  )
  const routes: IncomingRoute[] = []
  const claimed = new Set<string>()
  const suggestedChat = exact ?? input.intake?.route?.target
  const bySession = new Map<string, HeadquartersCard | null>()
  for (const work of eligible) {
    for (const id of new Set([...(work.lead ? [work.lead] : []), ...work.members])) {
      bySession.set(id, bySession.has(id) ? null : work)
    }
  }
  const attached = owned[0]
  const asker = attached?.questions.find((q) => q.id === question)?.asker
  const invalid =
    attached &&
    (!eligible.includes(attached) ||
      (exact &&
        (bySession.get(exact) !== attached || (asker !== exact && attached.lead !== exact))))
  const ambiguous =
    !!invalid ||
    owned.length > 1 ||
    (!!exact && !attached && (bySession.has(exact) || !input.address?.sameSessionOnly)) ||
    (!!suggestedChat && bySession.get(suggestedChat) === null)
  if (ambiguous) {
    conflicts.push('Вопрос связан с другой, завершённой или спорной работой. Уточните назначение.')
  }
  const priorWork =
    ambiguous || input.intake?.waitingReview
      ? undefined
      : (attached ?? (suggestedChat ? (bySession.get(suggestedChat) ?? undefined) : undefined))
  const assignment = (work?: HeadquartersCard) =>
    work
      ? incomingHash(
          work.workId,
          work.revision,
          work.room,
          work.lead,
          work.members.toSorted(),
          work.result?.version,
          work.result?.phase,
          work.result?.stale,
          work.worktreeId,
          work.title,
          work.goal,
          work.next
        )
      : null
  function add(session: string, work?: HeadquartersCard) {
    if (claimed.has(session) || (input.address?.sameSessionOnly && session !== exact)) {
      return
    }
    const live = routeStamp(host, scope, session, exact)
    if (
      !live ||
      !live.session.worktreeId ||
      (scope.placeProject &&
        scope.placeProject.toLowerCase() !== live.session.project?.toLowerCase())
    ) {
      return
    }
    if (work && !(work.lead === session || work.members.includes(session))) {
      return
    }
    const match = session === exact
    const label =
      live.session.address ||
      [live.session.project, live.session.agent, session.slice(0, 8)].filter(Boolean).join(' · ')
    const workId = work?.workId ?? `chat:${session}`
    const target = {
      id: incomingHash('chat', workId, session, live.stamp, assignment(work)),
      sessionId: session,
      label,
      room: scope.room,
      workId,
      work: work?.title || label,
      kind: 'chat' as const,
      project: live.session.project,
      why: match
        ? input.waiting?.agentSessionId === session
          ? 'Вопрос задал этот чат.'
          : 'Работу по вопросу передали этому чату.'
        : work?.workId === priorWork?.workId && work
          ? 'Чат участвует в этом деле.'
          : 'Чат из той же рабочей области. Проверьте связь с сообщением.'
    }
    routes.push({
      target,
      session,
      repo: live.repoId,
      worktree: live.session.worktreeId,
      stamp: live.stamp
    })
    claimed.add(session)
  }
  if (exact && !ambiguous) {
    add(exact, owned[0])
  }
  if (!input.address?.sameSessionOnly && !(ambiguous && question)) {
    for (const [id, work] of bySession) {
      if (work) {
        add(id, work)
      }
    }
    for (const id of scope.repos) {
      const ws = newWorkspace(host, scope, id)
      if (!ws) {
        continue
      }
      if (question && (!priorWork || routerRepo(priorWork.worktreeId) !== id)) {
        continue
      }
      const workId = question && priorWork ? priorWork.workId : `new:${id}`
      routes.push({
        session: null,
        repo: id,
        worktree: ws.worktree,
        stamp: ws.stamp,
        target: {
          id: incomingHash(
            'new',
            workId,
            scope.key,
            ws.stamp,
            question ? assignment(priorWork) : null
          ),
          kind: 'new',
          label: `Новый локальный чат · ${ws.project}`,
          room: scope.room,
          project: ws.project,
          workId,
          work: question && priorWork ? priorWork.title : `Новое дело · ${ws.project}`,
          why: 'Новый чат в проверенном локальном проекте получит только показанный пакет.'
        }
      })
    }
  }
  const proposed = routes.find((r) => r.session === suggestedChat)
  const suggested =
    conflicts.length || input.intake?.waitingReview || input.intake?.newMark
      ? null
      : (proposed?.target.id ?? null)
  if (exact && !routes.some((r) => r.session === exact)) {
    conflicts.push('Чат, задавший вопрос, недоступен. Выберите адресата вручную.')
  }
  return {
    work: priorWork,
    ambiguous,
    routes,
    conflicts,
    suggested,
    basis: incomingHash(assignment(priorWork), suggested, ambiguous, conflicts)
  }
}
