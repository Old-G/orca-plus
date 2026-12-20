import type {
  IncomingAnalysis,
  IncomingAnalysisInput,
  IncomingEvidence,
  IncomingReview
} from '../../shared/hq-incoming-review'
import { incomingHash } from './hq-incoming-hold'
import { incomingInput, type IncomingInput } from './hq-incoming-input'
import type { IncomingRefresh } from './hq-incoming-source-refresh'
import { incomingScope, type IncomingHost } from './hq-incoming-scope'
import { reviewMemory } from './hq-incoming-targets'
import { routerRepo, scopedProject } from './hq-router-scope'
export type AnalysisReader = (input: IncomingAnalysisInput) => IncomingAnalysis
export type PreparedIncoming = NonNullable<Awaited<ReturnType<typeof prepareIncoming>>>
export async function prepareIncoming(
  host: IncomingHost,
  itemId: string,
  analyze: AnalysisReader,
  refresh?: (input: IncomingInput) => Promise<IncomingRefresh | null>
) {
  const captured = incomingInput(host.runtime, itemId)
  if (!captured) {
    return null
  }
  const { hqPath, hqActiveSpace } = host.store.getSettings()
  if (hqActiveSpace && captured.address && captured.address.room !== hqActiveSpace) {
    return null
  }
  const currentView = () => {
    const settings = host.store.getSettings()
    return settings.hqPath === hqPath && settings.hqActiveSpace === hqActiveSpace
  }
  const live =
    refresh && !captured.stale && !host.runtime.pulseIntake().reviews.prior(captured.keys)
      ? await refresh(captured)
      : null
  if (live && incomingInput(host.runtime, itemId)?.basis !== captured.basis) {
    return null
  }
  const read = () => incomingInput(host.runtime, itemId, live?.scout, live?.scoutAuthorId)
  const input = live?.scout ? read() : captured
  if (!input) {
    return null
  }
  const scope = input.stale ? null : await incomingScope(host, input).catch(() => null)
  if (read()?.basis !== input.basis || (live?.current && !live.current())) {
    return null
  }
  if (!currentView() || (scope && hqActiveSpace && scope.room !== hqActiveSpace)) {
    return null
  }
  if (live?.scout && !scope) {
    return null
  }
  const memory = scope ? reviewMemory(host, input, scope) : null
  const { item, answer, source, author, link, at } = input
  const verified = scope ? live?.verified : undefined
  const original = verified?.quote?.original ?? input.original
  const questionLink = live?.question?.link ?? input.questionLink
  const proof = memory?.work
  const sourceGroup = incomingHash('source', input.origin.sourceAccount, input.keys)
  const evidence: IncomingEvidence[] = [
    {
      id: incomingHash(sourceGroup, 'source'),
      groupId: sourceGroup,
      origin: 'source',
      kind: 'source',
      relation: 'context',
      title: author,
      at,
      ...(link ? { url: link } : {})
    }
  ]
  const unassigned =
    !!answer &&
    source === 'slack' &&
    !!input.waiting &&
    !input.waiting.agentSessionId &&
    !answer.sessionId
  const scopedQuestion =
    unassigned &&
    scope &&
    scope.currentSource?.() &&
    ((!input.waiting?.project && !input.waiting?.worktreeId) ||
      scopedProject(
        scope,
        input.waiting?.project ?? null,
        routerRepo(input.waiting?.worktreeId ?? null)
      )) &&
    (!scope.placeProject ||
      !input.waiting?.project ||
      scope.placeProject.toLowerCase() === input.waiting.project.toLowerCase()) &&
    verified?.current() &&
    verified.account === input.origin.sourceAccount &&
    verified.quote?.question?.text &&
    live?.question?.text === verified.quote.question.text
  let question: string | null = null
  if (
    answer &&
    scope &&
    (input.address?.room === scope.room || scopedQuestion) &&
    !live?.problem &&
    !(source === 'clickup' && verified && !live?.question)
  ) {
    question = live?.question?.text || answer.asked || answer.question
    evidence.push({
      id: incomingHash(answer.waitingId),
      groupId: incomingHash('question', answer.waitingId),
      origin: 'waiting',
      relation: 'supports',
      kind: 'question',
      title: question,
      at: answer.askedAt,
      ...(questionLink ? { url: questionLink } : {})
    })
    const current = proof?.questions.find((q) => q.id === answer.waitingId)
    for (const row of current?.answers.slice(-4) ?? []) {
      if (row.id === current?.pendingId || row.text === original || !row.text) {
        continue
      }
      evidence.push({
        kind: 'reply',
        title: row.text,
        origin: row.correction ? 'correction' : 'history',
        at: row.at,
        id: incomingHash(answer.waitingId, row.id),
        groupId: incomingHash('question', answer.waitingId),
        relation: row.correction ? 'competes' : 'context'
      })
    }
  }
  if (proof && !proof.review) {
    const groupId = incomingHash('work', proof.workId)
    for (const line of [proof.title, proof.goal, proof.next].filter(Boolean)) {
      evidence.push({
        kind: 'work',
        origin: proof.plan ? 'plan' : 'assignment',
        title: line,
        groupId,
        id: incomingHash(groupId, proof.revision, line),
        relation: answer ? 'supports' : 'context'
      })
    }
  }
  const doubts = [...(memory?.conflicts ?? [])]
  if (live?.question?.changed) {
    doubts.push('Исходный вопрос изменился. Сверьте новую редакцию перед передачей.')
  }
  if (original !== input.original) {
    doubts.push('В источнике текст обновлён или длиннее выдержки. Проверьте полную цитату.')
  }
  if (input.intake?.waitingReview) {
    doubts.push('Возможны разные вопросы. Уточните дело и выберите чат.')
  }
  if (!memory?.suggested) {
    doubts.push('Адресата нужно уточнить.')
  }
  if (input.intake?.waitingReview || memory?.ambiguous) {
    evidence.push({
      kind: 'conflict',
      title: 'Есть несколько возможных связей с вопросом или делом.',
      origin: input.intake?.waitingReview ? 'waiting' : 'assignment',
      relation: 'competes',
      id: incomingHash('conflict', input.basis)
    })
  }
  const blockers = [...input.conflicts]
  if (unassigned && !question && !live?.problem) {
    blockers.push(
      'Не удалось подтвердить вопрос в рабочей области источника. Проверьте исходный вопрос в Slack.'
    )
  }
  if (live?.problem) {
    blockers.push(live.problem)
  }
  if (memory?.ambiguous && answer) {
    blockers.push('Уточните назначение по вопросу, прежде чем передавать ответ.')
  }

  if (!scope) {
    blockers.push('Не удалось однозначно определить рабочую область источника.')
  } else if (!memory?.routes.length) {
    blockers.push('Нет доступного локального чата или проекта для передачи.')
  }
  if (proof?.review) {
    blockers.push('Текущее назначение по делу нужно проверить.')
  }
  if (proof && (proof.state === 'done' || proof.result?.stale)) {
    blockers.push('Дело изменилось или завершено.')
  }
  const prior = host.runtime.pulseIntake().reviews.prior(input.keys)
  if (prior) {
    blockers.push('По этому сообщению уже принято решение. Проверьте статус.')
  }
  const work = proof?.title ?? null
  const next = question
    ? input.waiting?.nextAction ||
      proof?.next ||
      'Проверь, отвечает ли сообщение на вопрос, и укажи, что осталось выяснить.'
    : 'Проверь источник и объясни, какие действия нужны.'
  const revision = incomingHash(
    input.basis,
    hqPath,
    hqActiveSpace,
    live?.version,
    scope?.key,
    memory?.basis,
    evidence,
    host.runtime.pulseIntake().reviews.status(itemId)?.operation,
    prior?.operation,
    prior?.state
  )
  let advice: IncomingAnalysis = { summary: '', reasons: [], next: '' }
  if (scope) {
    try {
      advice = analyze({
        provider: source,
        author,
        original,
        question,
        work,
        next,
        evidence: structuredClone(evidence),
        sourceGroup,
        revision,
        blockers: [...blockers]
      })
    } catch {
      /* Source review remains available without a suggestion. */
    }
  }
  const summary =
    (typeof advice?.summary === 'string' ? advice.summary.trim() : '') ||
    (question ? 'Ответ на открытый вопрос.' : 'Входящее сообщение требует разбора.')
  const review: IncomingReview = {
    itemId: item.id,
    revision,
    source,
    author,
    original,
    link,
    question,
    questionLink: question ? questionLink : null,
    work,
    room: scope?.room ?? null,
    summary,
    reasons: Array.isArray(advice?.reasons)
      ? advice.reasons.filter((v) => typeof v === 'string')
      : [],
    doubts: [
      ...new Set([
        ...doubts,
        ...(Array.isArray(advice?.doubts) ? advice.doubts.filter((v) => typeof v === 'string') : [])
      ])
    ],
    next: (typeof advice?.next === 'string' ? advice.next.trim() : '') || next,
    body: summary,
    evidence,
    blockers,
    state: !prior ? 'open' : prior.state === 'queued' ? 'queued' : 'unknown',
    targets: blockers.length ? [] : (memory?.routes.map((r) => r.target) ?? []),
    suggested: blockers.length ? null : (memory?.suggested ?? null),
    canSkip: !prior && !input.stale && !input.intake?.deliveryPending
  }
  const current = (targetId?: string) => {
    if (!currentView() || read()?.basis !== input.basis || (live?.current && !live.current())) {
      return false
    }
    if (!scope) {
      return !targetId
    }
    if (!scope.currentSource?.()) {
      return false
    }
    const fresh = reviewMemory(host, input, scope)
    return (
      fresh.basis === memory?.basis &&
      (!targetId || fresh.routes.some((r) => r.target.id === targetId))
    )
  }
  return { review, input, scope, verified, routes: memory?.routes ?? [], current }
}
