import type { ClickUpComment, ClickUpTask } from '../../shared/clickup-types'
import {
  clickUpQuestionRef,
  parseClickUpWaitingRef,
  type ClickUpChatRef,
  type ClickUpTaskRef
} from '../../shared/hq-clickup-waiting-source'
import { hqClickUpCardIds, hqClickUpMessageIds } from '../../shared/hq-intake-external'
import { clickUpCommentForOwner } from '../../shared/hq-reply-addressee'
import { hqAskedAt } from '../../shared/hq-waiting-intent'
import { slackTsAt } from '../../shared/hq-waiting-replies'
import { clickUpConnectionRevision } from '../clickup/clickup-client'
import { clickUpTaskReader } from '../clickup/clickup-tasks'
import {
  getClickUpChat,
  listWaitingReplies,
  listWaitingTaskComments
} from '../clickup/clickup-waiting'
import { clickUpCardAccount } from './hq-router-scope'
import {
  hold,
  verified,
  type IncomingSourceInput,
  type SourceResult
} from './hq-incoming-source-types'

type Reader = ReturnType<typeof clickUpTaskReader>
type Viewer = Awaited<ReturnType<Reader['viewer']>>
type Message = ClickUpComment & { editedAt?: number | null; parentId?: string | null }
type History = { messages: Message[]; scope: unknown[]; revision: unknown[] }

function receipt(input: IncomingSourceInput, url: URL) {
  const { link, intake } = input
  const ref = parseClickUpWaitingRef(link)
  if (!ref || url.hash || url.hostname !== 'app.clickup.com') {
    return null
  }
  const chat = 'channelId' in ref
  const allowed = chat ? ['also'] : ['comment', 'threadedComment', 'also']
  const query = url.searchParams
  const [newest, ...older] = hqClickUpMessageIds(link)
  if (
    !newest ||
    older.length >= 100 ||
    url.search.includes('%') ||
    [...query.keys()].some((key) => !allowed.includes(key) || query.getAll(key).length !== 1) ||
    (query.has('also') && (!older.length || query.get('also') !== older.join(','))) ||
    (intake && intake.ts !== hqClickUpCardIds(link)[0])
  ) {
    return null
  }
  return { ref, ids: [...older, newest] }
}

function questionOf({ waiting }: IncomingSourceInput, viewer: Viewer, task?: ClickUpTask | null) {
  if (!waiting) {
    return null
  }
  const source = parseClickUpWaitingRef(clickUpQuestionRef(waiting))
  const saved = waiting.questionLink ? parseClickUpWaitingRef(waiting.questionLink) : source
  if (
    !saved ||
    !source ||
    [source, saved].some((ref) => ref.workspaceId && ref.workspaceId !== viewer.workspaceId)
  ) {
    return null
  }
  if ('channelId' in source) {
    return 'channelId' in saved &&
      source.channelId === saved.channelId &&
      source.messageId === saved.messageId
      ? saved
      : null
  }
  return 'taskRef' in saved &&
    task &&
    [source, saved].every((ref) => task.id === ref.taskRef || task.customId === ref.taskRef) &&
    saved.commentId === source.commentId &&
    (!source.parentId || source.parentId === saved.parentId)
    ? saved
    : null
}

async function taskHistory(
  input: IncomingSourceInput,
  reader: Reader,
  viewer: Viewer,
  ref: ClickUpTaskRef,
  ids: string[]
): Promise<History | null> {
  const task = await reader.getTask(ref.taskRef)
  const question = questionOf(input, viewer, task)
  const parent = ref.parentId ?? input.sourceThread ?? null
  if (
    (input.waiting && (!question || !('taskRef' in question))) ||
    !task ||
    task.workspaceId !== viewer.workspaceId ||
    !task.updatedAt ||
    (task.id !== ref.taskRef && task.customId !== ref.taskRef) ||
    (input.sourceThread !== undefined && input.sourceThread !== parent) ||
    (parent && (!/^[A-Za-z0-9]+$/.test(parent) || ids.includes(parent)))
  ) {
    return null
  }
  const questionId = question && 'taskRef' in question ? question.commentId : null
  const questionRoot = question && 'taskRef' in question ? (question.parentId ?? questionId) : null
  if (
    input.waiting &&
    parent &&
    (!questionId || (questionRoot !== questionId && parent !== questionRoot))
  ) {
    return null
  }
  const required = parent ? [parent] : ids
  const roots = await reader.bind(listWaitingTaskComments)(
    task.id,
    Date.now(),
    !parent && questionRoot ? [...required, questionRoot] : required
  )
  if (
    parent &&
    (roots.filter((row) => row.id === parent).length !== 1 ||
      roots.some((row) => ids.includes(row.id)))
  ) {
    return null
  }
  const messages = parent ? await reader.bind(listWaitingReplies)(parent) : roots
  let asked: ClickUpComment | undefined
  if (questionId && questionRoot) {
    // Compact question links can point to a reply under the verified parent.
    const root = parent ?? questionRoot
    if (roots.filter((row) => row.id === root).length !== 1) {
      return null
    }
    const thread =
      questionId === root ? roots : parent ? messages : await reader.bind(listWaitingReplies)(root)
    const questions = thread.filter((row) => row.id === questionId)
    asked = questions[0]
    if (questions.length !== 1 || asked?.author?.id !== viewer.id || !asked.createdAt) {
      return null
    }
  }
  const after = asked?.createdAt ?? (input.waiting ? hqAskedAt(input.waiting) : 0)
  return {
    messages: messages.filter((message) => (message.createdAt ?? 0) > after),
    scope: ['task', task.id, parent],
    revision: [task.updatedAt, task.listId, task.spaceId, questionId, asked?.body, asked?.createdAt]
  }
}

async function chatHistory(
  input: IncomingSourceInput,
  reader: Reader,
  viewer: Viewer,
  ref: ClickUpChatRef,
  author: string
): Promise<History | null> {
  const question = questionOf(input, viewer)
  if (
    (input.waiting && !question) ||
    (question && (!('channelId' in question) || question.channelId !== ref.channelId))
  ) {
    return null
  }
  const messageId =
    question && 'channelId' in question ? question.messageId : (input.sourceThread ?? null)
  if (messageId && !/^[a-zA-Z0-9_-]+$/.test(messageId)) {
    return null
  }
  const after = input.waiting ? hqAskedAt(input.waiting) : 0
  const chat = await reader.bind(getClickUpChat)(
    { ...ref, kind: messageId ? 'message' : 'chat', messageId },
    { ...viewer, recipient: author },
    after
  )
  const root = chat.question?.parentId ?? chat.question?.id ?? null
  if (
    (messageId && (chat.question?.id !== messageId || chat.question.author?.id !== viewer.id)) ||
    (!chat.direct && !root)
  ) {
    return null
  }
  return {
    messages: chat.messages.filter(
      (message) =>
        message.createdAt > (chat.question?.createdAt ?? after) &&
        (message.parentId ? message.parentId === root : chat.direct && !chat.question?.parentId)
    ),
    scope: ['chat', ref.channelId],
    revision: [chat.direct, messageId, root, chat.question?.body, chat.question?.editedAt]
  }
}

function matchMessages(
  input: IncomingSourceInput,
  ids: string[],
  history: History,
  viewer: Viewer,
  author: string,
  chat: boolean
) {
  const lines: string[] = []
  const versions: unknown[] = []
  const times: string[] = []
  let latest = 0
  let thread: string | null | undefined
  for (const id of ids) {
    const found = history.messages.filter((message) => message.id === id)
    const [message] = found
    if (
      !message ||
      found.length !== 1 ||
      message.author?.id !== author ||
      (!chat && input.author !== message.author.username) ||
      !message.body.trim() ||
      !clickUpCommentForOwner(message.body, viewer.username) ||
      !message.createdAt ||
      !Number.isSafeInteger(message.createdAt)
    ) {
      return null
    }
    if (chat) {
      if (thread !== undefined && thread !== message.parentId) {
        return null
      }
      thread = message.parentId
      if (
        thread === undefined ||
        (input.sourceThread !== undefined && thread !== input.sourceThread)
      ) {
        return null
      }
    }
    const at = message.editedAt ?? message.createdAt
    if (at <= latest || !Number.isSafeInteger(at)) {
      return null
    }
    latest = at
    times.push(slackTsAt(at))
    lines.push(input.waiting || input.intake?.waitingReview ? message.body.trim() : message.body)
    versions.push([
      id,
      author,
      message.author.username,
      message.body,
      message.createdAt,
      message.editedAt
    ])
  }
  const saved = input.waiting?.replyParts ?? (input.waiting ? [input.waiting.replyTs] : null)
  if (
    (saved && (saved.length !== times.length || saved.some((ts, i) => ts !== times[i]))) ||
    (input.waiting && times.at(-1) !== input.waiting.replyTs) ||
    (input.intake && input.intake.at !== latest) ||
    input.original !== lines.join(input.waiting ? '\n\n' : '\n')
  ) {
    return null
  }
  return { versions, thread }
}

export async function verifyClickUpSource(
  input: IncomingSourceInput,
  url: URL
): Promise<SourceResult> {
  const author = input.waiting?.replyAuthorId ?? input.sourceAuthorId
  const batch = receipt(input, url)
  if (!batch || !author) {
    return hold('The ClickUp comment IDs or original author could not be verified.')
  }
  const { ref, ids } = batch
  const reader = clickUpTaskReader()
  const viewer = await reader.viewer()
  const account = clickUpCardAccount(viewer)
  if (
    !account ||
    account !== (input.sourceAccount ?? input.intake?.sourceAccount) ||
    viewer.id === author ||
    (ref.workspaceId && ref.workspaceId !== viewer.workspaceId)
  ) {
    return hold('The ClickUp account, workspace or author no longer matches the original.')
  }
  const chat = 'channelId' in ref
  const history = chat
    ? await chatHistory(input, reader, viewer, ref, author)
    : await taskHistory(input, reader, viewer, ref, ids)
  if (!history) {
    return hold('The original ClickUp task, chat or parent message is unavailable.')
  }
  const match = matchMessages(input, ids, history, viewer, author, chat)
  if (!match) {
    return hold('The complete ClickUp text, order or author could not be confirmed.')
  }
  return verified(
    input,
    account,
    [viewer.workspaceId, ...history.scope, match.thread, ids],
    ['person', author, clickUpConnectionRevision(), ...history.revision, match.versions],
    reader.current
  )
}
