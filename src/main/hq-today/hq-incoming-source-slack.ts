import { slackMessageForOwner } from '../../shared/hq-reply-addressee'
import {
  conflictingSlackReply,
  fitBodies,
  isHqReactionReply,
  parseSlackMessageRef,
  parseSlackThreadRef
} from '../../shared/hq-waiting-replies'
import { withSlackReader } from '../slack/slack-reader'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'
import { asSlackRecord, slackRequest } from '../slack/slack-request'
import { slackMessageAsHeard } from '../slack/slack-voice-message'
import { plainSlackText } from '../slack/slack-plain-text'
import { incomingSlackAccount } from './hq-incoming-source-account'
import {
  hold,
  verified,
  type IncomingSourceInput,
  type SourceResult
} from './hq-incoming-source-types'

const TS = /^\d{10}\.\d{6}$/

function slackParts(input: IncomingSourceInput, url: URL) {
  const { waiting, intake, link, sourceThread } = input
  const ref = parseSlackMessageRef(link)
  const query = url.searchParams
  if (
    !ref ||
    !/^\/archives\/[CDG][A-Z0-9]+\/p\d{16}$/.test(url.pathname) ||
    url.hash ||
    [...query.keys()].some(
      (key) => !['thread_ts', 'cid'].includes(key) || query.getAll(key).length !== 1
    ) ||
    (query.has('cid') && query.get('cid') !== ref.channel)
  ) {
    return null
  }
  const thread = query.get('thread_ts')
  const root = thread === ref.ts ? null : thread
  const question = waiting ? parseSlackThreadRef(waiting.sourceRef || waiting.source) : null
  const author = waiting?.replyAuthorId ?? intake?.authorSlackId
  const ids = intake ? [intake.ts, ...(intake.more ?? [])] : (waiting?.replyParts ?? [ref.ts])
  if (
    !author ||
    !/^[UW][A-Z0-9]+$/.test(author) ||
    author === 'USLACKBOT' ||
    (input.sourceAuthorId && input.sourceAuthorId !== author) ||
    !ids.length ||
    ids.length > 100 ||
    ids.some((id, i) => !TS.test(id) || (i > 0 && id <= ids[i - 1])) ||
    (root !== null && (!TS.test(root) || root >= ids[0])) ||
    (sourceThread !== undefined && (sourceThread === ref.ts ? null : sourceThread) !== root) ||
    (waiting &&
      (isHqReactionReply(waiting) ||
        conflictingSlackReply(waiting.sourceRef || waiting.source, link) ||
        (!ref.channel.startsWith('D') && (!question || !root)) ||
        (waiting.sourceRef && !question) ||
        ref.ts !== waiting.replyTs ||
        ids.at(-1) !== ref.ts)) ||
    (intake &&
      (ref.ts !== intake.ts ||
        ref.channel !== intake.channel ||
        (intake.threadTs === intake.ts ? null : intake.threadTs) !== root ||
        intake.files.length ||
        (intake.lastTs && intake.lastTs !== ids.at(-1)) ||
        (intake.dmParts &&
          (intake.dmParts.length !== ids.length ||
            intake.dmParts.some(
              (part, i) => part.ts !== ids[i] || part.more?.length || part.files.length
            )))))
  ) {
    return null
  }
  return { channel: ref.channel, ids, root, author }
}

async function readSlackQuestion(
  input: IncomingSourceInput,
  token: string,
  owner: string,
  parts: NonNullable<ReturnType<typeof slackParts>>,
  origin: string
) {
  const waiting = input.waiting
  if (!waiting) {
    return null
  }
  const { channel, root, ids } = parts
  const ref = waiting.questionLink || waiting.sourceRef || waiting.source
  const named = parseSlackMessageRef(ref)
  const thread = parseSlackThreadRef(ref)?.threadTs ?? root
  const sent =
    waiting.sentMessageId && TS.test(waiting.sentMessageId) ? waiting.sentMessageId : null
  const ts = input.sourceQuestionTs ?? sent ?? named?.ts
  if (
    !ts ||
    !TS.test(ts) ||
    ts >= ids[0] ||
    (thread && ts < thread) ||
    (root && thread !== root) ||
    (sent && sent !== ts) ||
    (named && named.channel !== channel) ||
    (waiting.questionLink && (!named || named.ts !== ts)) ||
    (ref.startsWith('https://') && new URL(ref).origin !== origin)
  ) {
    return null
  }
  const range = { channel, oldest: ts, latest: ts, inclusive: true, limit: 2 }
  const parent = thread && thread !== ts ? thread : null
  const batch = parent
    ? await slackRequest(token, 'conversations.replies', { ...range, ts: parent })
    : await slackRequest(token, 'conversations.history', range)
  if (
    !Array.isArray(batch.messages) ||
    batch.has_more ||
    asSlackRecord(batch.response_metadata).next_cursor
  ) {
    return null
  }
  const rows = batch.messages.map(asSlackRecord).filter((row) => row.ts === ts)
  const question = rows[0]
  if (
    rows.length !== 1 ||
    question.type !== 'message' ||
    question.user !== owner ||
    question.hidden ||
    question.bot_id ||
    question.app_id ||
    (question.channel !== undefined && question.channel !== channel) ||
    (question.subtype &&
      question.subtype !== 'thread_broadcast' &&
      question.subtype !== 'me_message') ||
    (question.thread_ts === ts ? null : (question.thread_ts ?? null)) !== parent ||
    (question.files !== undefined && (!Array.isArray(question.files) || question.files.length)) ||
    typeof question.text !== 'string' ||
    !question.text.trim()
  ) {
    return null
  }
  const edit = asSlackRecord(question.edited)
  if (
    question.edited &&
    (typeof edit.ts !== 'string' || !TS.test(edit.ts) || edit.user !== owner)
  ) {
    return null
  }
  const query = parent ? `?thread_ts=${parent}&cid=${channel}` : ''
  return {
    text: plainSlackText(question.text),
    link: `${origin}/archives/${channel}/p${ts.replace('.', '')}${query}`,
    version: [ts, owner, parent, question.text, question.subtype, edit.ts, edit.user],
    edited: !!question.edited
  }
}

export async function verifySlackSource(
  input: IncomingSourceInput,
  url: URL,
  refresh: boolean
): Promise<SourceResult> {
  const parts = slackParts(input, url)
  if (!parts) {
    return hold(
      'The Slack message IDs, thread or author are incomplete. Check the original in Slack.'
    )
  }
  const meta = getSlackReaderMetadata()
  const account = incomingSlackAccount()
  if (!meta || !account || account !== (input.sourceAccount ?? input.intake?.sourceAccount)) {
    return hold('The original Slack account or workspace is unavailable.')
  }
  const { channel, ids, root, author } = parts
  const current = () => getSlackReaderMetadata() === meta && incomingSlackAccount() === account
  const result = await withSlackReader(async (token, owner) => {
    const auth = await slackRequest(token, 'auth.test')
    if (
      !current() ||
      owner !== meta.user.id ||
      auth.user_id !== owner ||
      auth.team_id !== meta.teamId ||
      owner === author ||
      typeof auth.url !== 'string' ||
      new URL(auth.url).origin !== url.origin
    ) {
      return hold('The Slack account or workspace no longer matches the original.')
    }
    const user = asSlackRecord((await slackRequest(token, 'users.info', { user: author })).user)
    if (
      user.id !== author ||
      user.is_bot !== false ||
      user.is_app_user ||
      user.deleted ||
      !current()
    ) {
      return hold('The Slack author could not be verified as a person.')
    }
    const question = input.waiting
      ? await readSlackQuestion(input, token, owner, parts, url.origin)
      : null
    if (
      (input.waiting && (!question || (input.question && question.text !== input.question))) ||
      !current()
    ) {
      return hold(
        'The original Slack question changed or could not be verified. Review the source.'
      )
    }
    const latest = ids.at(-1) ?? ''
    const range = { channel, oldest: ids[0], latest, inclusive: true, limit: 200 }
    const batch = root
      ? await slackRequest(token, 'conversations.replies', { ...range, ts: root })
      : await slackRequest(token, 'conversations.history', range)
    if (
      !Array.isArray(batch.messages) ||
      batch.has_more ||
      asSlackRecord(batch.response_metadata).next_cursor
    ) {
      return hold('Slack did not return the complete message range.')
    }
    const messages = batch.messages.map(asSlackRecord)
    const ordered = root ? messages : messages.toReversed()
    const selected = ordered.filter(({ ts }) => typeof ts === 'string' && ids.includes(ts))
    if (
      selected.length !== ids.length ||
      selected.some((message, i) => message.ts !== ids[i]) ||
      messages.some(
        (message) =>
          typeof message.ts === 'string' &&
          message.user === author &&
          message.ts > ids[0] &&
          message.ts < latest &&
          !ids.includes(message.ts) &&
          (message.thread_ts === message.ts ? null : (message.thread_ts ?? null)) === root
      )
    ) {
      return hold('The Slack message order or set of replies changed.')
    }
    const lines: string[] = []
    const versions: unknown[] = []
    let edited = false
    for (const [index, ts] of ids.entries()) {
      const message = input.waiting ? selected[index] : slackMessageAsHeard(selected[index])
      if (
        !message ||
        message.type !== 'message' ||
        (message.channel !== undefined && message.channel !== channel) ||
        message.user !== author ||
        message.bot_id ||
        message.app_id ||
        message.hidden ||
        (message.subtype &&
          message.subtype !== 'thread_broadcast' &&
          message.subtype !== 'me_message') ||
        (message.thread_ts === ts ? null : (message.thread_ts ?? null)) !== root ||
        (message.files !== undefined && (!Array.isArray(message.files) || message.files.length)) ||
        typeof message.text !== 'string' ||
        !message.text.trim() ||
        (input.waiting && !slackMessageForOwner(message.text, owner))
      ) {
        return hold('A Slack message is missing or its thread, author or role changed.')
      }
      const edit = asSlackRecord(message.edited)
      if (
        message.edited &&
        (typeof edit.ts !== 'string' || !TS.test(edit.ts) || edit.ts <= ts || edit.user !== author)
      ) {
        return hold('The Slack edit could not be verified.')
      }
      edited ||= !!message.edited
      const text = input.intake?.waitingReview ? message.text : plainSlackText(message.text)
      const dm = input.intake?.dmParts?.[index]
      if (dm && dm.length !== text.length) {
        return hold('The parts of this Slack message changed.')
      }
      lines.push(input.waiting ? `${input.author}: ${text}` : text)
      versions.push([ts, author, message.text, message.subtype, edit.ts, edit.user])
    }
    const original = lines.join('\n')
    if (
      input.original !== original &&
      !(refresh && input.waiting && (edited || input.original === fitBodies(lines, '\n')))
    ) {
      return hold('The Slack text changed or the card contains a shortened copy.')
    }
    const person = [author, user.name, asSlackRecord(user.profile).display_name]
    return verified(
      input,
      account,
      [meta.teamId, channel, root, ids],
      ['person', person, meta.updatedAt, question, versions],
      current,
      undefined,
      question
        ? {
            original,
            question: { text: question.text, link: question.link, edited: question.edited }
          }
        : undefined
    )
  })
  return result ?? hold('The original Slack reader is unavailable.')
}
