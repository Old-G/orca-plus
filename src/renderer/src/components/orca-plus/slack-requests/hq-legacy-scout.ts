import { coversScout } from '../../../../../shared/hq-covered-slack'
import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../../../../shared/hq-slack-request-bell'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import type { HqCardTarget } from '../hq/hq-card-request'
import { suggestBoardReview } from '../pulse-bell/hq-route-send'

async function selectedRequest(id: string) {
  const rows = await window.api.pulseBell.list().catch(() => [])
  const matches = rows.filter(
    (item) =>
      item.kind === HQ_SLACK_REQUEST_BELL_KIND &&
      item.doneAt === null &&
      readHqSlackRequestRef(item.refId)?.id === id
  )
  const choices = matches.length
    ? matches
    : rows.filter((item) => item.doneAt === null && coversScout(item, id))
  return choices.length === 1 && !isIncomingReview(choices[0]) ? choices[0] : null
}

export async function scoutHandoff(id: string, take = false) {
  const bell = window.api.pulseBell
  if (!bell?.incomingReview) {
    return undefined
  }
  const original = await selectedRequest(id)
  const card: HqCardTarget = {
    inbox: (row) =>
      original ? row.id === original.id : readHqSlackRequestRef(row.refId)?.id === id
  }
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
    suggestBoardReview(card)
    return false
  }
  const selection = {
    id: original.id,
    refId: original.refId,
    scoutId: id,
    ...(take ? { scoutTake: true as const } : {})
  }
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
        suggestBoardReview(card)
        return false
      }
      return true
    }
  }
}
