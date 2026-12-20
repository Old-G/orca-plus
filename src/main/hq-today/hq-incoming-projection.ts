import { hqPlaceKey, type HqLedgerSignal } from '../../shared/hq-ledger'
import { readHqSlackRequestRef } from '../../shared/hq-slack-request-bell'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { HqLedgerCardMessage } from '../orca-plus/pulse/pulse-ledger-cards'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { holdIntake, incomingHash } from './hq-incoming-hold'
import { originKey } from './hq-incoming-origin'

type Source = Pick<OrcaRuntimeService, 'pulseIntake' | 'pulseAttribution'>

function ledgerProof(id: string, row: HqLedgerCardMessage) {
  return incomingHash(id, row.ts, row.authorId, row.author, row.link, row.at, row.text)
}

// Only the authenticated reader can bind a folded display row to an individual ledger message.
export function captureSlackProjection(
  source: Pick<Source, 'pulseIntake'>,
  signal: HqLedgerSignal,
  conversation: string,
  account: string
) {
  const ref = parseSlackMessageRef(signal.link)
  const thread = parseSlackThreadRef(signal.link)
  if (
    !ref ||
    !thread ||
    !account ||
    !signal.forOwner ||
    signal.fromOwner ||
    signal.reader !== 'slack-api' ||
    !signal.authorId ||
    !signal.author ||
    signal.ts !== ref.ts ||
    signal.key !== hqPlaceKey(signal.link) ||
    !holdIntake(ref)
  ) {
    return
  }
  source.pulseIntake().reviews.capture(originKey(`ledger:${ref.channel}`, ref.ts), {
    sourceAccount: account,
    sourceAuthorId: signal.authorId,
    sourceThread: thread.threadTs === ref.ts ? null : thread.threadTs,
    sourceRecord: ledgerProof(conversation, signal)
  })
}

export function resolveSlackProjection(
  source: Source,
  folded: HqIntake | null,
  request: string | null,
  link: string | null
): HqIntake | null {
  const ref = parseSlackMessageRef(link)
  if (!ref || !link) {
    return null
  }
  const { channel, ts } = ref
  const key = folded ? `slack:${channel}:${folded.ts}` : hqPlaceKey(link)
  if (
    !key ||
    (folded
      ? folded.channel !== channel ||
        folded.lastTs !== ts ||
        folded.permalink !== link ||
        folded.pasted ||
        folded.sent ||
        folded.taken ||
        folded.aiVia ||
        folded.forwardedBy ||
        folded.deliveryPending ||
        folded.wholeThread
      : readHqSlackRequestRef(request)?.id !== `${channel}:${ts}`)
  ) {
    return null
  }
  const proof = source.pulseIntake().reviews.origin(originKey(`ledger:${channel}`, ts))
  if (
    !proof?.sourceRecord ||
    !proof.sourceAccount ||
    !proof.sourceAuthorId ||
    (folded &&
      (folded.authorSlackId !== proof.sourceAuthorId ||
        (folded.sourceAccount && folded.sourceAccount !== proof.sourceAccount)))
  ) {
    return null
  }
  const row = source.pulseAttribution().card(key)
  const message = row?.messages.at(-1)
  if (
    !row ||
    row.key !== key ||
    !message ||
    !message.text.trim() ||
    !message.author ||
    message.authorId !== proof.sourceAuthorId ||
    message.link !== link ||
    message.ts !== ts ||
    ledgerProof(row.id, message) !== proof.sourceRecord ||
    (folded && (folded.conversationId !== row.id || folded.author !== message.author))
  ) {
    return null
  }
  return {
    channel,
    ts,
    threadTs: proof.sourceThread ?? null,
    author: message.author,
    authorSlackId: message.authorId,
    sourceAccount: proof.sourceAccount,
    text: message.text,
    at: message.at,
    permalink: link,
    venue: channel.startsWith('D') ? 'dm' : channel.startsWith('G') ? 'group' : 'channel',
    via: 'mention',
    conversationId: row.id,
    ...(folded?.sourceScope ? { sourceScope: folded.sourceScope } : {}),
    ...(folded?.route ? { route: folded.route } : {}),
    lastTs: ts,
    links: [],
    files: [],
    repoId: null,
    project: row.project,
    summary: ''
  }
}
