// Custom build (outgoing-footer): the task a message to a person is about and the ref the history finds it
// by. Since 24.12 (owner) nothing is added to the text: where it came from is in our own send record.
import { parseClickUpTaskReference } from '../clickup-task-reference'
import type { OutgoingDraftCall } from './outgoing-action'

export type OutgoingTaskRef = {
  /** `DEV-123`, or the task id when the workspace has no custom ids. */
  id: string
  url: string | null
  name: string | null
}

const TASK_URL = /https?:\/\/app\.clickup\.com\/t\/[\w/-]+/i
// Why: only DEV- is the team's task prefix; ISO-8601, UTF-8 and the like are not tasks.
const TASK_CUSTOM_ID = /\b(DEV-\d{2,7})\b/

/** Six characters of the held call's id: short enough to type, unique enough within a week. */
export function outgoingRef(draftId: string): string {
  return draftId
    .replace(/[^0-9a-z]/gi, '')
    .slice(0, 6)
    .toLowerCase()
}

/** Slack messages and ClickUp comments reach a person to read; nothing else can be answered. */
export function outgoingToPerson(call: OutgoingDraftCall | null | undefined): boolean {
  if (!call?.editField) {
    return false
  }
  if (/slack/i.test(call.service)) {
    return /\b(send|reply|schedule)\b/.test(call.operation) && !/\bdraft\b/.test(call.operation)
  }
  return /clickup/i.test(call.service) && /\bcomment\b/.test(call.operation)
}

/** The first ClickUp task a text links or names, in the order given. */
export function findOutgoingTask(
  ...texts: readonly (string | null | undefined)[]
): OutgoingTaskRef | null {
  for (const text of texts) {
    if (!text) {
      continue
    }
    const url = TASK_URL.exec(text)?.[0] ?? null
    const linked = url ? parseClickUpTaskReference(url) : null
    if (url && linked) {
      return { id: linked.id, url, name: null }
    }
    const custom = TASK_CUSTOM_ID.exec(text)?.[1]
    if (custom) {
      return { id: custom, url: null, name: null }
    }
  }
  return null
}
