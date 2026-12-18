import {
  HQ_INTAKE_KIND,
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqClickUpCardIds } from '../../shared/hq-intake-external'
import { hqWaitingEvidence } from '../../shared/hq-waiting-replies'
import type { HqReplyIntent } from '../../shared/hq-waiting-intent'
import { routerWorkSession } from './hq-router-chats'
import { scopedProject, routerRepo, type HqRouterScope, type RouterPlace } from './hq-router-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type Review = Extract<HqReplyIntent, { kind: 'ambiguous' }>
type Message = Pick<
  HqIntake,
  | 'channel'
  | 'ts'
  | 'threadTs'
  | 'author'
  | 'authorSlackId'
  | 'venue'
  | 'permalink'
  | 'at'
  | 'text'
  | 'more'
  | 'sourceAccount'
>

// A review can concern the middle of an existing DM. Keep its original key and all source parts.
function reviewSource(message: Message, saved?: HqIntake) {
  if (
    !saved?.more?.length ||
    saved.channel === 'clickup' ||
    saved.venue !== 'dm' ||
    saved.authorSlackId !== message.authorSlackId ||
    saved.threadTs !== message.threadTs
  ) {
    return { ...message, text: message.text.slice(0, HQ_INTAKE_TEXT_MAX), links: [], files: [] }
  }
  const ids = [...new Set([saved.ts, ...saved.more, message.ts, ...(message.more ?? [])])]
  const text = saved.text.includes(message.text)
    ? saved.text
    : message.text.includes(saved.text)
      ? message.text
      : [saved.text, message.text].join('\n')
  return {
    ...message,
    ts: saved.ts,
    at: saved.at,
    permalink: saved.permalink,
    files: saved.files,
    links: saved.links,
    more: ids.slice(1),
    lastAt: Math.max(saved.lastAt ?? saved.at, message.at),
    ...(text === saved.text && ids.length === saved.more.length + 1
      ? { dmParts: saved.dmParts }
      : {}),
    text
  }
}

function reviewIds(card: HqIntake) {
  const parts = card.channel === 'clickup' ? hqClickUpCardIds(card.permalink) : (card.more ?? [])
  return [card.ts, ...parts].map((ts) => hqIntakeKey({ channel: card.channel, ts }))
}

export type HqWaitingReviews = {
  held: (channel: string, ts: string) => boolean
  show: (message: Message, review: Review) => Promise<void>
}

/** Keep the decision on the source card, including after a restart or switching feed modes. */
export function hqWaitingReviews(
  runtime: Pick<
    OrcaRuntimeService,
    'pulseListInbox' | 'pulseAddInboxItem' | 'pulseSetInboxCard' | 'pulseGetSession' | 'pulseRouter'
  >,
  scopeOf: (place: RouterPlace) => Promise<HqRouterScope | null>,
  since?: number
): HqWaitingReviews {
  const held = new Set<string>()
  const open = new Map<string, { id: string; refId: string; card: HqIntake }>()
  for (const item of runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since })) {
    if (!item.dedupeKey || !item.refId) {
      continue
    }
    const card = readHqIntake(item.refId)
    if (!card || card.pasted) {
      continue
    }
    for (const key of reviewIds(card)) {
      if (card.waitingReview || (card.sent && !card.aiVia) || card.taken) {
        held.add(key)
      } else if (item.doneAt === null) {
        open.set(key, { id: item.id, refId: item.refId, card })
      }
    }
  }
  return {
    held: (channel, ts) => held.has(hqIntakeKey({ channel, ts })),
    show: async (message, { choices, why }) => {
      const key = hqIntakeKey(message)
      if (held.has(key)) {
        return
      }
      const existing = open.get(key)
      const source = reviewSource(message, existing?.card)
      const scope = await scopeOf(source).catch(() => null)
      if (
        existing &&
        !runtime
          .pulseListInbox(false, { kind: HQ_INTAKE_KIND, since })
          .some((item) => item.id === existing.id && item.refId === existing.refId)
      ) {
        return
      }
      const scoped = choices.filter((waiting) => {
        if (
          !scope ||
          (scope.placeProject && waiting.project?.toLowerCase() !== scope.placeProject)
        ) {
          return false
        }
        if (!waiting.agentSessionId) {
          return (
            !scope.watchedLead &&
            scopedProject(scope, waiting.project, routerRepo(waiting.worktreeId))
          )
        }
        const session = runtime.pulseGetSession(waiting.agentSessionId)
        return (
          session &&
          routerWorkSession(runtime, scope, session) &&
          (!waiting.project || waiting.project.toLowerCase() === session.project?.toLowerCase()) &&
          (!waiting.worktreeId || waiting.worktreeId === session.worktreeId)
        )
      })
      const [first, ...rest] = scoped.flatMap((waiting) => {
        const session = waiting.agentSessionId && runtime.pulseGetSession(waiting.agentSessionId)
        return session ? [{ session, waiting }] : []
      })
      const card: HqIntake = {
        repoId: null,
        project: null,
        ...source,
        ...(message.channel === 'clickup'
          ? {}
          : { via: 'mention' as const, directRequest: true as const }),
        ...(scope ? { sourceScope: scope.key } : {}),
        route:
          first && scope
            ? {
                scope: scope.key,
                worktreeId: first.session.worktreeId,
                target: first.session.sessionId,
                targetTitle: first.session.address || first.waiting.title,
                repoId: routerRepo(first.session.worktreeId),
                project: first.session.project,
                level: 'worker',
                how: 'question',
                why,
                manual: true,
                askFirst: true,
                auto: false,
                model: null,
                confidence: null,
                alternatives: rest
                  .filter(({ session }) => session.sessionId !== first.session.sessionId)
                  .map(({ session, waiting }) => ({
                    sessionId: session.sessionId,
                    title: session.address || waiting.title,
                    worktreeId: session.worktreeId,
                    repoId: routerRepo(session.worktreeId)
                  }))
              }
            : undefined,
        summary: [why, ...scoped.map((waiting) => waiting.title.slice(0, 100))].join(' · '),
        waitingReview: scoped.map(
          (waiting) =>
            hqWaitingEvidence(waiting.questionLink ?? (waiting.sourceRef || waiting.source))
              ?.link ?? waiting.id
        )
      }
      const item = hqIntakeBellItem(card)
      if (existing) {
        runtime.pulseSetInboxCard(existing.id, {
          title: item.title,
          body: item.body ?? null,
          refId: item.refId ?? null
        })
      } else {
        runtime.pulseAddInboxItem({ ...item, kind: HQ_INTAKE_KIND })
      }
      for (const id of reviewIds(card)) {
        held.add(id)
      }
    }
  }
}
