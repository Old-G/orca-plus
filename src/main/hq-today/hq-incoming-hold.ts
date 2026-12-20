import { createHash } from 'node:crypto'
import { HQ_INCOMING_REVIEW_ACTION, isIncomingReview } from '../../shared/hq-incoming-review'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../shared/hq-slack-request-bell'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../shared/hq-waiting-reply-bell'
import { hqSourceService } from '../../shared/hq-source-link'
import { hqClickUpCardIds } from '../../shared/hq-intake-external'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { PulseInboxInput, PulseInboxItem, PulseWaiting } from '../../shared/pulse-types'

type Item = Pick<PulseInboxInput, 'kind' | 'refId'>
type Place = Pick<HqIntake, 'channel' | 'ts'> & Partial<HqIntake>
type Policy = {
  active: () => boolean
  held: (keys: string[]) => boolean
  item?: (id: string) => PulseInboxItem | null
}
let policy: Policy | undefined
let generation = 0
export const legacyGeneration = () => generation
export function invalidateLegacyRoutes() {
  generation++
}
export function bindIncomingHold(next: Policy | undefined) {
  policy = next
  invalidateLegacyRoutes()
}
export function incomingManual() {
  try {
    return policy?.active() ?? false
  } catch {
    return true
  }
}
export function incomingHash(...parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
export function incomingKey(channel: string, ts: string) {
  return incomingHash('incoming', channel, ts)
}
function held(keys: string[]) {
  try {
    return !!keys.length && (incomingManual() || !!policy?.held(keys))
  } catch {
    return true
  }
}
export function intakeKeys(card: Place) {
  if (
    card.pasted ||
    card.sent ||
    card.taken ||
    card.aiVia ||
    card.forwardedBy ||
    !(
      card.channel === 'clickup' ||
      card.channel === 'gitlab' ||
      /^[CDG][A-Z0-9]+$/.test(card.channel)
    )
  ) {
    return []
  }
  const parts = card.conversationId && card.lastTs ? [card.lastTs] : [card.ts, ...(card.more ?? [])]
  if (card.channel === 'clickup') {
    parts.push(...hqClickUpCardIds(card.permalink ?? null))
  }
  return [...new Set(parts)].map((ts) => incomingKey(card.channel, ts))
}
export function waitingKeys(
  w: Pick<PulseWaiting, 'id' | 'replyTs' | 'replyLink' | 'sourceRef' | 'replyParts'>
) {
  if (!w.replyTs || hqSourceService(w.replyLink || w.sourceRef || '') === 'gmail') {
    return []
  }
  const keys = [incomingKey(`waiting:${w.id}`, w.replyTs)]
  const slack = parseSlackMessageRef(w.replyLink) ?? parseSlackThreadRef(w.sourceRef)
  if (slack) {
    for (const ts of [w.replyTs, ...(w.replyParts ?? [])]) {
      keys.push(incomingKey(slack.channel, ts))
    }
  }
  for (const id of hqClickUpCardIds(w.replyLink ?? null)) {
    keys.push(incomingKey('clickup', id))
  }
  return [...new Set(keys)]
}
/** The task and comment a ClickUp scout card (`clickup:<task>:<comment>`) stands for. */
export function clickUpScoutComment(id: string) {
  const match = /^clickup:([A-Za-z0-9-]+):([A-Za-z0-9]+)$/.exec(id)
  return match ? { task: match[1], comment: match[2] } : null
}
// Why (Codex 20.12 P1): the scout card and the ledger's card for one comment are one thing.
function requestKeys(id: string) {
  const slack = /^([CDG][A-Z0-9]+):(\d+\.\d+)$/.exec(id)
  const clickUp = clickUpScoutComment(id)
  return [
    slack ? incomingKey(slack[1], slack[2]) : incomingKey('request', id),
    ...(clickUp ? [incomingKey('clickup', `comment:${clickUp.comment}`)] : [])
  ]
}
export function incomingKeys(item: Item) {
  if (item.kind === HQ_INTAKE_KIND) {
    const card = readHqIntake(item.refId ?? null)
    return card ? intakeKeys(card) : []
  }
  if (item.kind === HQ_WAITING_REPLY_KIND) {
    const ref = readHqWaitingReplyRef(item.refId ?? null)
    return ref
      ? waitingKeys({
          id: ref.waitingId,
          replyTs: ref.replyTs,
          replyLink: ref.replyLink || ref.link,
          sourceRef: ref.questionLink ?? null
        })
      : []
  }
  if (item.kind === HQ_SLACK_REQUEST_BELL_KIND) {
    const ref = readHqSlackRequestRef(item.refId ?? null)
    if (!ref || /^(?:mail|gmail)[:_-]/i.test(ref.id)) {
      return []
    }
    return requestKeys(ref.id)
  }
  return []
}

export const holdIntake = (card: Place) => held(intakeKeys(card))
export const holdWaiting = (w: PulseWaiting) => held(waitingKeys(w))
export const holdAnswer = (id: string, ts: string) => held([incomingKey(`waiting:${id}`, ts)])
export function holdRequest(id: string) {
  if (/^(?:mail|gmail)[:_-]/i.test(id)) {
    return false
  }
  return held(requestKeys(id))
}
export function heldInboxAction(id: string) {
  try {
    return protectIncoming(policy?.item?.(id))
  } catch {
    return true
  }
}
export function protectIncoming(item: PulseInboxItem | null | undefined) {
  return isIncomingReview(item) || (!!item && item.doneAt === null && held(incomingKeys(item)))
}

export const reviewActions = () => [{ id: HQ_INCOMING_REVIEW_ACTION, label: 'Review on Mac' }]

export function legacyPromptHeld(prompt: string, items: readonly PulseInboxItem[]) {
  if (
    /^Orca\+ · the owner (?:wrote to this chat from HQ\+:|answered your last turn from HQ\+ \(«)/.test(
      prompt
    )
  ) {
    return false
  }
  if (incomingManual()) {
    return true
  }
  return items.some((item) => {
    if (!isIncomingReview(item)) {
      return false
    }
    const answer = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
    const request = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
    const links = [answer?.link, answer?.replyLink, answer?.questionLink, request?.permalink]
    if (links.some((value) => value && prompt.includes(value))) {
      return true
    }
    if (
      answer &&
      !links.some(Boolean) &&
      prompt.includes(answer.question) &&
      prompt.includes(answer.author)
    ) {
      return true
    }
    if (item.kind === HQ_SLACK_REQUEST_BELL_KIND && item.refId) {
      try {
        const link: unknown = JSON.parse(item.refId)?.link
        return typeof link === 'string' && !!link && prompt.includes(link)
      } catch {
        return false
      }
    }
    return false
  })
}
