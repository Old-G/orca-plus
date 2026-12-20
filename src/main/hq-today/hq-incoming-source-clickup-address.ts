import type { ClickUpTask } from '../../shared/clickup-types'
import { clickUpQuestionRef, parseClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import { hqClickUpCardIds, hqClickUpMessageIds } from '../../shared/hq-intake-external'
import type { IncomingSourceInput } from './hq-incoming-source-types'

export function receipt(input: IncomingSourceInput, url: URL) {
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

export function questionOf(
  { waiting }: IncomingSourceInput,
  viewer: { workspaceId: string },
  task?: ClickUpTask | null
) {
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
