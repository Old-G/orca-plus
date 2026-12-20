import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../shared/hq-slack-request-bell'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import { slackMessageForOwner } from '../../shared/hq-reply-addressee'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'
import { withSlackReader } from '../slack/slack-reader'
import { slackRequest, asSlackRecord } from '../slack/slack-request'
import { plainSlackText } from '../slack/slack-plain-text'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { holdRequest, incomingHash } from './hq-incoming-hold'
import { originKey } from './hq-incoming-origin'
import { incomingSlackAccount } from './hq-incoming-source-account'
import { requestLink, type IncomingInput } from './hq-incoming-input'
import { slackParts, readSlackQuestion } from './hq-incoming-source-slack'

type Reader = Pick<OrcaRuntimeService, 'pulseIntake'>
export type SlackRefresh = {
  scout?: HqIntake
  question?: { link: string; text: string; changed: boolean }
  version?: string
  current?: () => boolean
  problem?: string
}

const unavailable = {
  problem: 'Не удалось проверить оригинал в Slack. Сверьте источник и обновите карточку.'
}

// A scout file supplies a location, never the reader identity, author or original text.
export function bindScoutReader(runtime: Reader, items: readonly PulseBellInput[]) {
  let account: string | undefined
  for (const item of items) {
    const ref =
      item.kind === HQ_SLACK_REQUEST_BELL_KIND ? readHqSlackRequestRef(item.refId ?? null) : null
    const id = ref && /^([CDG][A-Z0-9]+):(\d{10}\.\d{6})$/.exec(ref.id)
    if (!ref || !id || !holdRequest(ref.id)) {
      continue
    }
    const link = requestLink(item.refId ?? null)
    const location = parseSlackMessageRef(link)
    if (location?.channel !== id[1] || location.ts !== id[2]) {
      continue
    }
    account ??= incomingSlackAccount()
    if (account) {
      runtime.pulseIntake().reviews.capture(originKey(`scout:${id[1]}`, id[2]), {
        sourceAccount: account,
        sourceRecord: incomingHash(ref.id, link)
      })
    }
  }
}

async function readScout(
  token: string,
  owner: string,
  link: string,
  channel: string,
  ts: string,
  account: string
): Promise<SlackRefresh | null> {
  const thread = parseSlackThreadRef(link)
  if (!thread || thread.channel !== channel) {
    return null
  }
  const root = thread.threadTs === ts ? null : thread.threadTs
  if (root && root >= ts) {
    return null
  }
  const range = { channel, oldest: ts, latest: ts, inclusive: true, limit: 2 }
  const batch = root
    ? await slackRequest(token, 'conversations.replies', { ...range, ts: root })
    : await slackRequest(token, 'conversations.history', range)
  if (
    !Array.isArray(batch.messages) ||
    batch.has_more ||
    asSlackRecord(batch.response_metadata).next_cursor
  ) {
    return null
  }
  const rows = batch.messages.map(asSlackRecord).filter((row) => row.ts === ts)
  const message = rows[0]
  if (
    rows.length !== 1 ||
    message.type !== 'message' ||
    typeof message.user !== 'string' ||
    !/^[UW][A-Z0-9]+$/.test(message.user) ||
    message.user === owner ||
    message.user === 'USLACKBOT' ||
    (message.channel !== undefined && message.channel !== channel) ||
    message.hidden ||
    message.app_id ||
    message.bot_id ||
    message.subtype ||
    (message.files !== undefined && (!Array.isArray(message.files) || message.files.length)) ||
    (message.thread_ts === ts ? null : (message.thread_ts ?? null)) !== root ||
    typeof message.text !== 'string' ||
    !message.text.trim() ||
    !slackMessageForOwner(message.text, owner) ||
    (!channel.startsWith('D') && !message.text.includes(`<@${owner}>`))
  ) {
    return null
  }
  const user = asSlackRecord((await slackRequest(token, 'users.info', { user: message.user })).user)
  if (user.id !== message.user || user.is_bot !== false || user.is_app_user || user.deleted) {
    return null
  }
  const author = [asSlackRecord(user.profile).display_name, user.real_name, user.name].find(
    (value): value is string => typeof value === 'string' && !!value.trim() && !/[\r\n]/.test(value)
  )
  if (!author) {
    return null
  }
  const scout: HqIntake = {
    channel,
    ts,
    threadTs: root,
    author,
    authorSlackId: message.user,
    venue: channel.startsWith('D') ? 'dm' : channel.startsWith('G') ? 'group' : 'channel',
    sourceAccount: account,
    via: 'mention',
    at: Math.round(Number(ts) * 1000),
    text: plainSlackText(message.text),
    permalink: link,
    links: [],
    files: [],
    project: null,
    repoId: null,
    summary: ''
  }
  return { scout, version: incomingHash(scout, message.text, message.edited) }
}

export async function refreshIncomingSlack(
  runtime: Reader,
  input: IncomingInput
): Promise<SlackRefresh | null> {
  const { item, waiting, answer, raw, origin } = input
  const scout = item.kind === HQ_SLACK_REQUEST_BELL_KIND && !input.intake
  if (
    input.source !== 'slack' ||
    !raw ||
    (!scout &&
      (!waiting ||
        !origin.sourceAccount ||
        !(
          origin.sourceQuestionTs ||
          answer?.asked ||
          waiting.questionLink ||
          waiting.sentMessageId
        )))
  ) {
    return null
  }
  try {
    const url = new URL(raw)
    const ref = parseSlackMessageRef(raw)
    if (
      !ref ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.href !== raw ||
      raw.length > 2048 ||
      !/^\/archives\/[CDG][A-Z0-9]+\/p\d{16}$/.test(url.pathname) ||
      [...url.searchParams.keys()].some(
        (k) => !['cid', 'thread_ts'].includes(k) || url.searchParams.getAll(k).length !== 1
      ) ||
      (url.searchParams.has('cid') && url.searchParams.get('cid') !== ref.channel)
    ) {
      return unavailable
    }
    const proof = scout
      ? runtime.pulseIntake().reviews.origin(originKey(`scout:${ref.channel}`, ref.ts))
      : origin
    const meta = getSlackReaderMetadata()
    const account = incomingSlackAccount()
    if (
      !proof ||
      !meta ||
      !account ||
      proof.sourceAccount !== account ||
      (scout &&
        (readHqSlackRequestRef(item.refId)?.id !== `${ref.channel}:${ref.ts}` ||
          proof.sourceRecord !== incomingHash(`${ref.channel}:${ref.ts}`, raw)))
    ) {
      return unavailable
    }
    const current = () => getSlackReaderMetadata() === meta && incomingSlackAccount() === account
    const result = await withSlackReader(async (token, owner): Promise<SlackRefresh | null> => {
      const auth = await slackRequest(token, 'auth.test')
      if (
        !current() ||
        owner !== meta.user.id ||
        auth.user_id !== owner ||
        auth.team_id !== meta.teamId ||
        typeof auth.url !== 'string' ||
        new URL(auth.url).origin !== url.origin
      ) {
        return null
      }
      if (scout) {
        return readScout(token, owner, raw, ref.channel, ref.ts, account)
      }
      const request = {
        ...origin,
        provider: input.source,
        link: raw,
        waiting,
        intake: null,
        author: input.author,
        original: input.original
      }
      const parts = slackParts(request, url)
      const question = parts && (await readSlackQuestion(request, token, owner, parts, url.origin))
      if (!question) {
        return null
      }
      const cached = answer?.asked
      const changed =
        question.edited ||
        !!(
          cached &&
          cached !== question.text &&
          !(cached.length === 600 && question.text.startsWith(cached))
        )
      return {
        question: { text: question.text, link: question.link, changed },
        version: incomingHash(account, question.version)
      }
    })
    return result && current() ? { ...result, current } : unavailable
  } catch {
    return unavailable
  }
}
