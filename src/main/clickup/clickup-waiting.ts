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

/** Older questions can have fallen off the first 25 comments. */
export function listWaitingTaskComments(
  taskId: string,
  after: number,
  roots: readonly string[]
): Promise<ClickUpComment[]> {
  return withClickUpSession(async (session) => {
    const path = `/task/${encodeURIComponent(taskId)}/comment`
    const all = new Map<string, ClickUpComment>()
    let cursor = ''
    for (let page = 0; page < 5; page++) {
      const comments = checkedComments(await clickUpRequest(session.token, path + cursor))
      const last = comments.at(-1)
      if (last && all.has(last.id)) {
        throw new ClickUpApiError('Repeated ClickUp comment page.')
      }
      for (const comment of comments) {
        all.set(comment.id, comment)
      }
      if (
        comments.length < 25 ||
        (last?.createdAt && last.createdAt <= after && roots.every((id) => all.has(id)))
      ) {
        return [...all.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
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
