import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../../../../shared/hq-slack-request-bell'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { suggestBoardReview } from '../pulse-bell/hq-route-send'

async function selectedRequest(id: string) {
  const rows = await window.api.pulseBell.list().catch(() => [])
  const matches = rows.filter(
    (item) =>
      item.kind === HQ_SLACK_REQUEST_BELL_KIND &&
      item.doneAt === null &&
      readHqSlackRequestRef(item.refId)?.id === id
  )
  return matches.length === 1 && !isIncomingReview(matches[0]) ? matches[0] : null
}

export async function scoutHandoff(id: string) {
  const bell = window.api.pulseBell
  if (!bell?.incomingReview) {
    return undefined
  }
  const original = await selectedRequest(id)
  let createdTaskId: string | undefined
  const current = async () => {
    const mode = await bell.incomingReview?.({ type: 'mode' }).catch(() => null)
    if (mode?.kind !== 'mode' || mode.mode !== 'legacy' || mode.warning || !original) {
      return false
    }
    if (createdTaskId) {
      return true
    }
    const live = await selectedRequest(id)
    return live?.id === original.id && live.refId === original.refId
  }
  if (!original || !original.refId || !(await current())) {
    suggestBoardReview()
    return false
  }
  const selection = { id: original.id, refId: original.refId }
  return {
    created: (taskId?: string) => {
      createdTaskId = taskId
    },
    current,
    submit: async (worktreeId: string, prompt: string) => {
      const result =
        (await current()) &&
        (await bell
          .prepareIntakeStart?.(worktreeId, prompt, {
            ...selection,
            ...(createdTaskId ? { createdTaskId } : {})
          })
          .catch(() => null))
      if (!result || !('sessionId' in result)) {
        suggestBoardReview()
        return false
      }
      return true
    }
  }
}
