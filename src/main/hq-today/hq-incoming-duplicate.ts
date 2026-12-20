import { incomingSnapshot } from '../orca-plus/pulse/pulse-incoming-reviews'
import type { IncomingReviewResult } from '../../shared/hq-incoming-review'
import { incomingScope, type IncomingHost } from './hq-incoming-scope'
import { refreshPinnedSource } from './hq-incoming-source-refresh'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import { incomingHash, incomingKey } from './hq-incoming-hold'
import { incomingInput, type IncomingInput } from './hq-incoming-input'

// Distinct readers can wrap the same message differently. Only remove the waiting reader's own label.
export function reviewIdentity(
  input: IncomingInput,
  original = input.original,
  scopeKey = input.place?.sourceScope ?? input.place?.route?.scope
) {
  const { source, origin, author, waiting, keys, raw } = input
  if (!origin?.sourceAccount || !origin.sourceAuthorId || !raw || !original || input.stale) {
    return null
  }
  const physical = waiting
    ? keys.filter((k) => k !== incomingKey(`waiting:${waiting.id}`, waiting.replyTs ?? ''))
    : keys
  if (!physical.length) {
    return null
  }
  const slack = source === 'slack' ? parseSlackMessageRef(raw) : null
  if (source === 'slack' && !slack) {
    return null
  }
  const where = slack ? [slack.channel, parseSlackThreadRef(raw)?.threadTs] : raw
  const label = `${author}: `
  const text =
    waiting && slack && physical.length === 1 && original.startsWith(label)
      ? original.slice(label.length)
      : original
  return incomingHash(
    'event',
    source,
    origin.sourceAccount,
    origin.sourceAuthorId,
    where,
    ...(slack && scopeKey ? [scopeKey] : []),
    physical.toSorted(),
    text
  )
}

const unknown: IncomingReviewResult = {
  kind: 'unknown',
  message:
    'Для части сообщения уже есть решение. Не удалось подтвердить совпадение всей записи. Проверьте первоисточник без повторной отправки.'
}
export async function duplicateStatus(
  host: IncomingHost,
  itemId: string,
  read: (id: string) => Promise<IncomingReviewResult>
): Promise<IncomingReviewResult> {
  const { runtime, store } = host
  const db = runtime.pulseIntake().reviews
  const item = db.item(itemId)
  if (!item || item.doneAt !== null) {
    return read(itemId)
  }
  const existing = db.status(itemId)
  if (existing && existing.state !== 'rejected') {
    return existing.snapshot === incomingSnapshot(item) ? read(itemId) : unknown
  }
  const input = incomingInput(runtime, itemId)
  if (!input) {
    return read(itemId)
  }
  const prior = db.prior(input.keys)
  if (!prior || prior.item === incomingHash(itemId)) {
    return read(itemId)
  }
  let identity = reviewIdentity(input)
  let current = () => true
  if (input.source === 'slack') {
    const { hqPath, hqActiveSpace } = store.getSettings()
    const scope = await incomingScope(host, input).catch(() => null)
    if (!scope || !scope.currentSource?.() || (hqActiveSpace && scope.room !== hqActiveSpace)) {
      return unknown
    }
    const fresh = input.waiting ? await refreshPinnedSource(input).catch(() => null) : null
    const verified = fresh?.verified
    if (
      input.waiting &&
      (fresh?.problem ||
        !verified?.current() ||
        !verified.quote?.original ||
        verified.account !== input.origin.sourceAccount ||
        !verified.quote.question?.text)
    ) {
      return unknown
    }
    current = () => {
      const settings = store.getSettings()
      return (
        settings.hqPath === hqPath &&
        settings.hqActiveSpace === hqActiveSpace &&
        scope.currentSource?.() === true &&
        (!verified || verified.current())
      )
    }
    if (!current() || incomingInput(runtime, itemId)?.basis !== input.basis) {
      return unknown
    }
    identity = reviewIdentity(input, verified?.quote?.original, scope.key)
  }
  const source = identity && db.original(prior.operation, identity)
  if (!identity || !source || source === itemId) {
    return unknown
  }
  const owner = db.status(source)
  if (owner?.operation !== prior.operation) {
    return unknown
  }
  if (owner.state !== 'accepted' && owner.state !== 'skipped') {
    const result = await read(source)
    if (result.kind !== 'accepted' && result.kind !== 'skipped') {
      return result
    }
  }
  const settled = db.prior(input.keys)
  if (
    !settled ||
    settled.operation !== prior.operation ||
    !['skipped', 'accepted'].includes(settled.state)
  ) {
    return unknown
  }
  let session: string | undefined
  if (settled.state === 'accepted') {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return unknown
    }
    const proof = await host.deps.store
      .readCommandReceipt({ kind: 'global' }, prior.operation)
      .catch(() => null)
    if (host !== getStructuredAgentSessionHost() || proof?.verdict !== 'readable') {
      return unknown
    }
    const { receipt } = proof
    session = receipt.sessionId
    if (
      receipt.operationId !== prior.operation ||
      receipt.method !== 'agentSession.send' ||
      receipt.status !== 'accepted' ||
      incomingHash(session) !== settled.session ||
      !['hq-incoming-review', 'hq-waiting-replies'].some(
        (sender) => receipt.callerKey === `trusted-local:${sender}:${session}`
      )
    ) {
      return unknown
    }
  }
  if (
    !current() ||
    incomingInput(runtime, itemId)?.basis !== input.basis ||
    !db.resolveDuplicate(item, prior.operation, identity, session)
  ) {
    return unknown
  }
  if (settled.state === 'skipped') {
    return {
      kind: 'skipped',
      message: 'Это же сообщение уже было пропущено. Повторная карточка закрыта.'
    }
  }
  return {
    kind: 'accepted',
    message:
      session === input.waiting?.agentSessionId
        ? 'Этот чат ранее получил сообщение. Повторной отправки не было.'
        : 'Сообщение уже принял другой чат. Текущему адресату повторно ничего не отправлено.'
  }
}
