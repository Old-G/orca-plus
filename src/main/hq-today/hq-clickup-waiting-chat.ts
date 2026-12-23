import { hqAskedAt, hqReplySpeech } from '../../shared/hq-waiting-intent'
import { clickUpCommentForOwner } from '../../shared/hq-reply-addressee'
import type { PulseWaiting } from '../../shared/pulse-types'
import { parseClickUpWaitingRef, type ClickUpChatRef } from '../../shared/hq-clickup-waiting-source'
import type { ClickUpChatRead } from '../clickup/clickup-chat'
import type { AnswerRead } from './hq-clickup-waiting-contest'

export function chatAnswers(
  waiting: PulseWaiting,
  ref: ClickUpChatRef,
  viewer: { id: string; workspaceId: string; username: string },
  recipient: string,
  name: string | null,
  { direct, question, messages }: ClickUpChatRead,
  baseline: number,
  mechanical: boolean,
  ownAccounts?: ReadonlySet<string>
): AnswerRead {
  if (question?.author?.id !== viewer.id && ref.messageId) {
    throw new Error('Unverified ClickUp Chat question')
  }
  const threadId = question?.parentId ?? question?.id ?? null
  const after = question?.createdAt ?? hqAskedAt(waiting)
  const ordered = messages
    .filter(
      (item) =>
        item.id !== ref.messageId &&
        item.createdAt > after &&
        (item.parentId ? item.parentId === threadId : direct && !question?.parentId)
    )
    .sort((a, b) => a.createdAt - b.createdAt)
  const previous = parseClickUpWaitingRef(waiting.replyLink)
  const first = ordered.find(
    (item) =>
      (item.createdAt <= baseline ||
        (previous && 'messageId' in previous && previous.messageId === item.id)) &&
      item.author?.id === recipient &&
      clickUpCommentForOwner(item.body, viewer.username) &&
      ['mixed', 'answer'].includes(hqReplySpeech(item.body) ?? '')
  )
  // The owner may have resumed an old DM while its source was still unsupported.
  const cutoff =
    first && mechanical
      ? ordered.find((item) => item.author?.id === viewer.id && item.createdAt > first.createdAt)
      : null
  const since = Math.max(baseline, Math.round(Number(waiting.replyTs ?? 0) * 1000))
  const fresh = ordered
    .flatMap((item) => {
      const at = item.editedAt ?? item.createdAt
      if (
        !item.author ||
        (item.author.id !== recipient && (!mechanical || !item.parentId)) ||
        !clickUpCommentForOwner(item.body, viewer.username) ||
        item.author.id === viewer.id ||
        ownAccounts?.has(item.author.id) ||
        !item.body.trim() ||
        (previous &&
          'messageId' in previous &&
          previous.messageId === item.id &&
          waiting.reply === item.body.trim()) ||
        item.createdAt <= baseline ||
        at <= since ||
        (cutoff && at >= cutoff.createdAt)
      ) {
        return []
      }
      return [
        {
          ...item,
          createdAt: at,
          author: {
            ...item.author,
            username:
              item.author.id === recipient ? (name ?? item.author.username) : item.author.username
          }
        }
      ]
    })
    .sort((a, b) => a.createdAt - b.createdAt)
  return {
    waiting,
    recipient,
    after,
    taskId: `chat:${ref.channelId}`,
    chat: { workspaceId: viewer.workspaceId, channelId: ref.channelId, threadId },
    fresh,
    // The owner's interjection counts only after the first reply this question actually won.
    keep: (awarded) => {
      const start = awarded[0]?.createdAt
      const owner =
        mechanical && start
          ? ordered.find((item) => item.author?.id === viewer.id && item.createdAt > start)
          : null
      return awarded.filter((item) => !owner || (item.createdAt ?? 0) < owner.createdAt)
    },
    own: new Set(fresh.filter((item) => item.parentId).map((item) => item.id)),
    asked: question?.body.trim() || null
  }
}
