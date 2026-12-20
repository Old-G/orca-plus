import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../shared/hq-slack-request-bell'
import type { IncomingProvider } from '../../shared/hq-incoming-review'
import { hqSourceService } from '../../shared/hq-source-link'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../shared/hq-waiting-reply-bell'
import {
  conflictingSlackReply,
  hqWaitingEvidence,
  parseSlackMessageRef,
  parseSlackThreadRef
} from '../../shared/hq-waiting-replies'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { parseClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import { hqClickUpCardIds } from '../../shared/hq-intake-external'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { incomingSnapshot } from '../orca-plus/pulse/pulse-incoming-reviews'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { clickUpScoutComment, incomingHash, incomingKeys, waitingKeys } from './hq-incoming-hold'
import { resolveSlackProjection } from './hq-incoming-projection'
import { originKey } from './hq-incoming-origin'
import { hqWaitingRouterSent } from './hq-waiting-reply-pass'
import { hqRouterLogKey } from './hq-intake-close-route'

export function requestLink(ref: string | null) {
  try {
    const value: unknown = ref ? JSON.parse(ref) : null
    const link = value && typeof value === 'object' ? Reflect.get(value, 'link') : null
    return typeof link === 'string' ? link : null
  } catch {
    return null
  }
}
export type IncomingInput = NonNullable<ReturnType<typeof incomingInput>>
/** A ClickUp scout card is bound to the one comment its id names; only that read may stand for it. */
function boundClickUpScout(refId: string | null, scout?: HqIntake) {
  const bound = clickUpScoutComment(readHqSlackRequestRef(refId)?.id ?? '')
  const read = parseClickUpWaitingRef(scout?.permalink)
  return (
    !!bound &&
    scout?.channel === 'clickup' &&
    scout.ts === `comment:${bound.comment}` &&
    !!read &&
    'taskRef' in read &&
    read.commentId === bound.comment &&
    read.taskRef === bound.task
  )
}
export function incomingInput(
  runtime: OrcaRuntimeService,
  id: string,
  scout?: HqIntake,
  scoutAuthorId?: string
) {
  const db = runtime.pulseIntake().reviews
  const item = db.item(id)
  if (!item || !isIncomingReview(item)) {
    return null
  }
  const answer = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  const shown = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  const waiting = answer
    ? (runtime.pulseListWaitings({ status: 'open' }).find((w) => w.id === answer.waitingId) ?? null)
    : null
  const requested = item.kind === HQ_SLACK_REQUEST_BELL_KIND ? requestLink(item.refId) : null
  const direct =
    requested && scout && (scout.permalink === requested || boundClickUpScout(item.refId, scout))
      ? scout
      : null
  const raw =
    waiting?.replyLink ??
    shown?.permalink ??
    answer?.replyLink ??
    answer?.link ??
    direct?.permalink ??
    requested
  const link = hqWaitingEvidence(raw)?.link ?? null
  const kind = hqSourceService(link ?? '')
  const source: IncomingProvider = kind === 'gmail' || !kind ? 'unknown' : kind
  const questionLink =
    hqWaitingEvidence(waiting?.questionLink ?? waiting?.sourceRef ?? answer?.questionLink)?.link ??
    null
  const projected = !!shown?.conversationId || item.kind === HQ_SLACK_REQUEST_BELL_KIND
  const restored =
    direct ??
    (projected && source === 'slack'
      ? resolveSlackProjection(runtime, shown, item.refId, raw)
      : null)
  const intake = restored ?? shown
  const original =
    projected && !restored
      ? 'Полное сообщение пока не подтверждено.'
      : (answer?.reply ?? intake?.text ?? item.body ?? '')
  const author = answer?.author ?? intake?.author ?? 'Unknown'
  const entry = answer
    ? originKey(`waiting:${answer.waitingId}`, answer.replyTs)
    : intake
      ? originKey(
          direct
            ? `scout:${intake.channel}`
            : projected
              ? `ledger:${intake.channel}`
              : intake.channel,
          intake.ts
        )
      : null
  const stored = entry && (!projected || restored) ? db.origin(entry) : undefined
  const origin = {
    ...stored,
    sourceAccount:
      projected && !restored ? undefined : (stored?.sourceAccount ?? intake?.sourceAccount),
    sourceAuthorId:
      stored?.sourceAuthorId ??
      waiting?.replyAuthorId ??
      intake?.authorSlackId ??
      (direct?.channel === 'clickup' ? scoutAuthorId : undefined),
    sourceThread: stored?.sourceThread === undefined ? intake?.threadTs : stored.sourceThread
  }
  const keys = [...new Set([...incomingKeys(item), ...(waiting ? waitingKeys(waiting) : [])])]
  const conflicts: string[] = []
  if (projected && !restored) {
    conflicts.push(
      'В карточке только выдержка. Откройте источник и обновите карточку после повторного чтения. Без подтверждённого оригинала передача недоступна.'
    )
  } else if (!link || !raw || !origin.sourceAccount || source === 'unknown') {
    conflicts.push(
      'Исходная учётная запись или версия сообщения не подтверждена. Проверьте источник.'
    )
  }
  if (!original.trim() || !author.trim() || author === 'Unknown' || author === 'Someone') {
    conflicts.push('Не удаётся установить автора или получить полный текст.')
  }
  const stale =
    !!answer &&
    (!waiting ||
      waiting.replyDeliveredAt !== null ||
      waiting.replyTs !== answer.replyTs ||
      waiting.reply !== original)
  if (
    stale ||
    (answer &&
      waiting &&
      (waiting.agentSessionId !== answer.sessionId ||
        waiting.title !== answer.question ||
        conflictingSlackReply(waiting.sourceRef, waiting.replyLink)))
  ) {
    conflicts.push('Вопрос, версия ответа или адресат изменились. Откройте актуальный источник.')
  }
  const address = waiting?.replyTs
    ? runtime.pulseRouter().answerTarget(waiting.id, waiting.replyTs)
    : null
  if (waiting?.agentSessionId && !address) {
    conflicts.push('Вопрос или назначение изменились. Проверьте исходное дело.')
  }
  if (
    waiting &&
    source === 'slack' &&
    hqWaitingRouterSent((channel, ts) => runtime.pulseRouter().sentMessage(channel, ts))(waiting)
  ) {
    conflicts.push('Ответ уже поступил в чат.')
  }
  if (
    intake &&
    (intake.sent ||
      intake.taken ||
      intake.aiVia ||
      intake.deliveryPending ||
      runtime.pulseIntake().turns.lookup(intake) ||
      (restored && shown && runtime.pulseIntake().turns.lookup(shown)) ||
      [intake.ts, ...(intake.more ?? []), ...(restored && shown ? [shown.ts] : [])].some((ts) =>
        runtime
          .pulseRouter()
          .sends(hqRouterLogKey({ channel: intake.channel, ts }))
          .some((s) => s.refusedAt === null)
      ))
  ) {
    conflicts.push('Сообщение передано или ждёт подтверждения доставки.')
  }
  if (intake?.waitingReview && !intake.waitingReview.length) {
    conflicts.push('Сначала уточните, к какому вопросу относится сообщение.')
  }
  const slack = parseSlackMessageRef(raw)
  const cu = hqClickUpCardIds(raw)
  const synthetic: HqIntake | null =
    waiting && ((source === 'slack' && slack) || (source === 'clickup' && cu.length))
      ? {
          channel: slack?.channel ?? 'clickup',
          ts: slack?.ts ?? cu[0],
          threadTs:
            origin.sourceThread ?? (slack ? (parseSlackThreadRef(raw)?.threadTs ?? null) : null),
          author,
          authorSlackId: slack ? (origin.sourceAuthorId ?? null) : null,
          venue: slack?.channel.startsWith('D') ? 'dm' : 'channel',
          links: [],
          files: [],
          permalink: raw,
          at: waiting.repliedAt ?? item.createdAt,
          text: original,
          project: waiting.project,
          repoId: null,
          summary: '',
          more: slack ? waiting.replyParts?.filter((ts) => ts !== slack.ts) : cu.slice(1),
          sourceAccount: origin.sourceAccount
        }
      : null
  const basis = incomingHash(incomingSnapshot(item), waiting, address, origin, keys, restored)
  return {
    item,
    keys,
    answer,
    intake,
    waiting,
    source,
    link,
    questionLink,
    original,
    author,
    origin,
    address,
    conflicts,
    stale,
    place: intake ?? synthetic,
    basis,
    raw,
    at: waiting?.repliedAt ?? intake?.at ?? item.createdAt
  }
}
