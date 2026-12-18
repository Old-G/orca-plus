import type { ClickUpComment } from '../../shared/clickup-types'
import { withClickUpSession } from './clickup-client'
import { ClickUpApiError, clickUpRequest } from './clickup-request'
import { asClickUpRecord, mapClickUpComments } from './clickup-task-mapping'
import { readClickUpChat, type ClickUpChatRead } from './clickup-chat'
import type { ClickUpChatRef } from '../../shared/hq-clickup-waiting-source'

export function getClickUpChat(
  ref: ClickUpChatRef,
  viewer: { workspaceId: string; id: string; recipient: string },
  after: number
): Promise<ClickUpChatRead> {
  return withClickUpSession(async (session) => {
    if (session.workspaceId !== viewer.workspaceId || session.viewer.id !== viewer.id) {
      throw new ClickUpApiError('ClickUp account changed.')
    }
    const base = `/workspaces/${encodeURIComponent(session.workspaceId)}/chat`
    return readClickUpChat(
      (path) => clickUpRequest(session.token, base + path, {}, 'v3'),
      ref,
      viewer,
      after
    )
  })
}

const COMMENT_PAGE_SIZE = 25
const COMMENT_PAGE_LIMIT = 5

/** Only top-level comments appear on these pages. Replies need a separate parent lookup. */
export function listWaitingTaskComments(
  taskId: string,
  after: number,
  roots: readonly string[],
  foundParents?: (comments: readonly ClickUpComment[]) => Promise<boolean>
): Promise<ClickUpComment[]> {
  return withClickUpSession(async (session) => {
    const path = `/task/${encodeURIComponent(taskId)}/comment`
    const all = new Map<string, ClickUpComment>()
    let cursor = ''
    for (let page = 0; page < COMMENT_PAGE_LIMIT; page++) {
      const comments = checkedComments(await clickUpRequest(session.token, path + cursor))
      const last = comments.at(-1)
      if (last && all.has(last.id)) {
        throw new ClickUpApiError('Repeated ClickUp comment page.')
      }
      for (const comment of comments) {
        all.set(comment.id, comment)
      }
      const end = comments.length < COMMENT_PAGE_SIZE
      if (end || (last?.createdAt && last.createdAt <= after && roots.every((id) => all.has(id)))) {
        const history = [...all.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        // At the limit, let the caller reject each unverifiable question independently.
        if (
          end ||
          page + 1 === COMMENT_PAGE_LIMIT ||
          !foundParents ||
          (await foundParents(history))
        ) {
          return history
        }
      }
      if (!last?.createdAt) {
        throw new ClickUpApiError('Invalid ClickUp comment cursor.')
      }
      cursor = `?start=${last.createdAt}&start_id=${encodeURIComponent(last.id)}`
    }
    throw new ClickUpApiError('Incomplete ClickUp comment history.')
  })
}

function checkedComments(value: unknown): ClickUpComment[] {
  const raw = asClickUpRecord(value).comments
  const mapped = mapClickUpComments(value)
  if (!Array.isArray(raw) || mapped.length !== raw.length) {
    throw new ClickUpApiError('Invalid ClickUp comments response.')
  }
  return mapped
}

export function listWaitingReplies(commentId: string): Promise<ClickUpComment[]> {
  return withClickUpSession(async (session) =>
    checkedComments(
      await clickUpRequest(session.token, `/comment/${encodeURIComponent(commentId)}/reply`)
    ).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  )
}
