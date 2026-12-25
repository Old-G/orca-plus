import { incomingOrigin } from './hq-incoming-origin'
import {
  hqReplyCandidates,
  hqReplyGroups,
  hqReplyIntent,
  type HqReplyCandidate,
  type HqReplyPart
} from '../../shared/hq-waiting-intent'
import type {
  Gathered,
  HqSlackWaitingDeps,
  SlackReadApi,
  SlackReadMessage
} from './hq-slack-waiting-replies'
import { slackMessageUrl, slackTextLinks } from '../slack/slack-intake-links'
import { hqLetGoPass } from './hq-waiting-let-go'
import type { HqWaitingReviews } from './hq-waiting-review'

type Part = HqReplyPart & {
  message: SlackReadMessage
  channel: string
  threadTs: string | null
}

/** The one answered question a remark belongs to: the only one that saw it, or the only one of its thread. */
function answerOf({ candidates }: Part, answered: ReadonlySet<string>): string | null {
  const saw = candidates.filter(
    ({ waiting, place }) => place !== 'elsewhere' && answered.has(waiting.id)
  )
  const near = saw.length > 1 ? saw.filter(({ place }) => place === 'thread') : saw
  return near.length === 1 ? near[0].waiting.id : null
}

/** Read a message once, regardless of the number of open questions that saw it. */
export async function matchSlackAnswers(
  deps: HqSlackWaitingDeps,
  api: SlackReadApi,
  gathered: readonly Gathered[],
  reviews?: HqWaitingReviews
): Promise<Gathered[]> {
  const entries = new Map<string, Part>()
  const recipients = new Map<string, string | null>()
  const others: HqReplyCandidate[] = deps.listOpen().map((waiting) => {
    const recipient = waiting.personId ? deps.personSlackId(waiting.personId) : null
    recipients.set(waiting.id, recipient)
    return { waiting, recipient, place: 'elsewhere' }
  })
  const kept = new Map<string, Set<string>>()
  const keep = (id: string, ts: string) => {
    const parts = kept.get(id) ?? new Set()
    parts.add(ts)
    kept.set(id, parts)
  }
  for (const {
    watch: { waiting, thread },
    messages,
    channelOf,
    inThread,
    asked,
    ownerInPlace
  } of gathered) {
    const claimed = new Set([waiting.replyTs, ...(waiting.replyParts ?? [])])
    for (const message of messages) {
      if (waiting.replyTs && Number(message.ts) <= Number(waiting.replyTs)) {
        if (claimed.has(message.ts)) {
          keep(waiting.id, message.ts)
        }
        continue
      }
      const channel = channelOf.get(message.ts)
      if (!channel) {
        continue
      }
      const key = `${channel}:${message.ts}`
      const own = inThread.has(message.ts)
      const threadTs = own ? (message.threadTs ?? thread?.threadTs ?? null) : null
      const turn = ownerInPlace.filter((ts) => Number(ts) < Number(message.ts)).length
      const part: Part = entries.get(key) ?? {
        message,
        channel,
        threadTs,
        text: message.text,
        at: Number(message.ts) * 1000,
        author: message.user,
        place: [channel, threadTs, turn].join(':'),
        candidates: []
      }
      part.candidates.push({
        waiting,
        asked,
        recipient: recipients.get(waiting.id) ?? null,
        place: own ? 'thread' : 'conversation'
      })
      entries.set(key, part)
    }
  }
  for (const part of entries.values()) {
    part.candidates = hqReplyCandidates(part.candidates, others, part.at)
  }
  const letGo = deps.letGo?.()
  const pass = letGo && hqLetGoPass(letGo, [...entries.values()], deps.now())
  const later: Part[] = []
  const answered: { id: string; before: number }[] = []
  for (const batch of hqReplyGroups([...entries.values()])) {
    // A review just opened on an existing card can hold parts of another batch in this poll.
    const group = batch.filter(
      (part) => !reviews?.held(part.channel, part.message.ts) && !pass?.freed(part)
    )
    if (!group.length) {
      continue
    }
    const { message, channel, threadTs, author, at, candidates } = group[0]
    const text = group.map((part) => part.text).join('\n')
    const decision = hqReplyIntent(text, author, candidates)
    if (!decision || decision.kind === 'question') {
      if (decision) {
        pass?.asked(group)
      }
      continue
    }
    const verdict = pass ? await pass.judge(group, text) : 'take'
    if (verdict !== 'take') {
      later.push(...(verdict === 'later' ? group : []))
      continue
    }
    if (decision.kind === 'ambiguous') {
      if (reviews) {
        const permalink = await api.permalink(channel, message.ts).catch(() => null)
        const name = author
          ? (deps.knownName(author) ?? (await api.userName(author).catch(() => author)))
          : 'Someone'
        const base = permalink && URL.canParse(permalink) ? new URL(permalink).origin : null
        const dm = channel.startsWith('D')
        const parts = dm
          ? group.map(({ message: part, at }, index) => ({
              ts: part.ts,
              at,
              text: part.fileShare?.text ?? part.text,
              links: slackTextLinks(part.text),
              files: part.fileShare?.files ?? [],
              permalink:
                index === 0
                  ? permalink
                  : base
                    ? slackMessageUrl(base, channel, part.ts, threadTs)
                    : null
            }))
          : undefined
        await reviews.show(
          {
            channel,
            ts: message.ts,
            threadTs,
            authorSlackId: author,
            ...(incomingOrigin(api)?.sourceAccount
              ? { sourceAccount: incomingOrigin(api)?.sourceAccount }
              : {}),
            author: name,
            at,
            text,
            permalink,
            venue: dm ? 'dm' : 'channel',
            ...(parts ? { parts } : { more: group.slice(1).map((part) => part.message.ts) })
          },
          decision
        )
      }
      continue
    }
    for (const part of group) {
      keep(decision.waiting.id, part.message.ts)
    }
    answered.push({ id: decision.waiting.id, before: later.length })
  }
  // Why: past the answer after it a remark is never read again, and it has no card yet, so it goes with that
  // answer. After answers to several questions it goes with none: a chat would get words not said to it.
  for (const [index, part] of later.entries()) {
    const own = answerOf(part, new Set(answered.flatMap((a) => (index < a.before ? [a.id] : []))))
    if (own) {
      keep(own, part.message.ts)
    }
  }
  return gathered.flatMap((found) => {
    const { waiting } = found.watch
    const selected = kept.get(waiting.id)
    const messages = found.messages.filter(
      ({ ts }) => selected?.has(ts) && !reviews?.held(found.channelOf.get(ts) ?? '', ts)
    )
    return messages.some(
      (message) => !waiting.replyTs || Number(message.ts) > Number(waiting.replyTs)
    )
      ? [{ ...found, messages, earlier: new Set(later.map(({ message }) => message.ts)) }]
      : []
  })
}
