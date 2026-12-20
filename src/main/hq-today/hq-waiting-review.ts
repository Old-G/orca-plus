import { incomingOrigin, originKey } from './hq-incoming-origin'
import { holdIntake } from './hq-incoming-hold'
import {
  HQ_INTAKE_KIND,
  HQ_INTAKE_TEXT_MAX,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqDmParts, hqJoinDm, type HqDmBurstDraft } from '../../shared/hq-dm-burst'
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
> & {
  parts?: Pick<HqIntake, 'ts' | 'at' | 'text' | 'links' | 'files' | 'permalink'>[]
}

// A review can concern the middle of an existing DM. Keep its original key and all source parts.
function reviewSource({ parts, ...message }: Message, saved?: HqIntake) {
  const single = {
    ...message,
    text: message.text.slice(0, HQ_INTAKE_TEXT_MAX),
    links: [],
    files: []
  }
  if (message.channel === 'clickup' || message.venue !== 'dm') {
    return single
  }
  const prior =
    saved?.venue === 'dm' &&
    saved.channel === message.channel &&
    saved.authorSlackId === message.authorSlackId &&
    saved.threadTs === message.threadTs
      ? saved
      : undefined
  const byId = new Map<string, HqDmBurstDraft>()
  for (const part of prior ? hqDmParts(prior) : []) {
    byId.set(part.ts, part)
  }
  // Older cards have no text boundaries. Keep the whole block and add only unseen IDs.
  const legacy = prior?.more?.length && !prior.dmParts ? new Set([prior.ts, ...prior.more]) : null
  for (const part of parts?.length ? parts : [single]) {
    const block = legacy?.has(part.ts) ? prior : undefined
    const ts = block?.ts ?? part.ts
    const previous = byId.get(ts)
    byId.set(ts, {
      ...message,
      ...(block ?? part),
      text: block?.text ?? part.text.slice(0, HQ_INTAKE_TEXT_MAX),
      links: [...new Set([...(previous?.links ?? []), ...part.links])],
      files: [...new Set([...(previous?.files ?? []), ...part.files])],
      permalink: block ? block.permalink : (previous?.permalink ?? part.permalink),
      dmSeenAt: previous?.dmSeenAt
    })
  }
  const { ts, at, lastAt, text, links, files, permalink, more, dmParts, dmSeenAt } = hqJoinDm(
    [...byId.values()].sort((a, b) => Number(a.ts) - Number(b.ts))
  )
  return {
    ...message,
    ts,
    at,
    lastAt,
    text,
    links,
    files,
    permalink: permalink ?? null,
    more,
    dmParts,
    dmSeenAt
  }
}

function reviewIds(card: HqIntake) {
  const parts = card.channel === 'clickup' ? hqClickUpCardIds(card.permalink) : (card.more ?? [])
  return [card.ts, ...parts].map((ts) => hqIntakeKey({ channel: card.channel, ts }))
}

export type HqWaitingReviews = {
  held: (channel: string, ts: string) => boolean
  show: (message: Message, review: Review, current?: () => boolean) => Promise<void>
}

/** Keep the decision on the source card, including after a restart or switching feed modes. */
export function hqWaitingReviews(
  runtime: Pick<
    OrcaRuntimeService,
    'pulseListInbox' | 'pulseAddInboxItem' | 'pulseSetInboxCard' | 'pulseGetSession' | 'pulseRouter'
  > &
    Partial<Pick<OrcaRuntimeService, 'pulseIntake'>>,
  scopeOf: (place: RouterPlace) => Promise<HqRouterScope | null>,
  since?: number
): HqWaitingReviews {
  const held = new Set<string>()
  const open = new Map<string, { id: string; refId: string; card: HqIntake }>()
  // A card can gain new DM parts long after it was created.
  const filter = { kind: HQ_INTAKE_KIND }
  const items =
    since === undefined
      ? runtime.pulseListInbox(true, filter)
      : [
          ...runtime.pulseListInbox(false, filter),
          ...runtime.pulseListInbox(true, { ...filter, doneSince: since })
        ]
  for (const item of items) {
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
    show: async (message, { choices, why }, current) => {
      const key = hqIntakeKey(message)
      if (held.has(key) || current?.() === false) {
        return
      }
      const existing = open.get(key)
      const source = reviewSource(message, existing?.card)
      const scope = await scopeOf(source).catch(() => null)
      if (current?.() === false) {
        return
      }
      if (existing && message.channel === 'clickup') {
        const saved = existing.card
        if (
          saved.sent ||
          saved.sourceAccount !== message.sourceAccount ||
          (saved.sourceScope && saved.sourceScope !== scope?.key) ||
          (saved.route?.scope && saved.route.scope !== scope?.key)
        ) {
          return
        }
      }
      if (
        existing &&
        !runtime
          .pulseListInbox(false, filter)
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
      const origin = incomingOrigin(message)
      if (origin && holdIntake(card)) {
        runtime.pulseIntake?.().reviews.capture(originKey(card.channel, card.ts), origin)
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
