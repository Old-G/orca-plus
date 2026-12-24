import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../shared/hq-slack-request-bell'
import { parseClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import { clickUpCommentForOwner } from '../../shared/hq-reply-addressee'
import { clickUpTaskReader } from '../clickup/clickup-tasks'
import { listWaitingTaskComments } from '../clickup/clickup-waiting'
import { outgoingApprovalHqPath } from '../orca-plus/outgoing-approval/outgoing-approval-hq-config'
import { hqOwnClickUpAccounts } from './hq-own-message-deps'
import { clickUpCardAccount } from './hq-router-scope'
import { hqExternalIntake } from './hq-external-card'
import { clickUpScoutComment } from './hq-incoming-hold'
import type { IncomingInput } from './hq-incoming-input'
import type { IncomingRefresh } from './hq-incoming-source-refresh'
import { verifyIncomingSource } from './hq-incoming-source'

const unavailable = {
  problem: 'Не удалось проверить оригинал в ClickUp. Сверьте источник и обновите карточку.'
}
const TEXT_MAX = 2_000

// A scout file supplies a location, never the reader identity, author or original text: the one comment
// its id names is read again through the authenticated ClickUp reader and verified like a ledger card.
export async function refreshClickUpScout(input: IncomingInput): Promise<IncomingRefresh | null> {
  const bound = clickUpScoutComment(readHqSlackRequestRef(input.item.refId)?.id ?? '')
  const requested = parseClickUpWaitingRef(input.raw)
  if (
    input.item.kind !== HQ_SLACK_REQUEST_BELL_KIND ||
    !bound ||
    !requested ||
    !('taskRef' in requested)
  ) {
    return null
  }
  try {
    const reader = clickUpTaskReader()
    const viewer = await reader.viewer()
    const account = clickUpCardAccount(viewer)
    const task = await reader.getTask(bound.task)
    if (
      !account ||
      !task ||
      task.id !== bound.task ||
      task.workspaceId !== viewer.workspaceId ||
      (requested.taskRef !== task.id && requested.taskRef !== task.customId)
    ) {
      return unavailable
    }
    const roots = await reader.bind(listWaitingTaskComments)(task.id, Date.now(), [bound.comment])
    const found = roots.filter((row) => row.id === bound.comment)
    const message = found[0] as ((typeof roots)[number] & { editedAt?: number | null }) | undefined
    if (
      found.length !== 1 ||
      !message?.author ||
      message.author.id === viewer.id ||
      (await hqOwnClickUpAccounts(outgoingApprovalHqPath())).has(message.author.id) ||
      !message.body.trim() ||
      !message.createdAt ||
      !clickUpCommentForOwner(message.body, viewer.username)
    ) {
      return unavailable
    }
    const link = `https://app.clickup.com/t/${task.id}?comment=${bound.comment}`
    const scout = hqExternalIntake({
      link,
      author: message.author.username,
      authorId: message.author.id,
      text: message.body.slice(0, TEXT_MAX),
      label: null,
      at: message.editedAt ?? message.createdAt,
      sourceAccount: account
    })
    if (!scout) {
      return unavailable
    }
    const verified = await verifyIncomingSource(
      {
        provider: 'clickup',
        waiting: null,
        intake: scout,
        link,
        author: scout.author,
        original: scout.text,
        sourceAccount: account,
        sourceAuthorId: message.author.id,
        sourceThread: null
      },
      'refresh'
    )
    if (!verified.ok || !verified.quote || !verified.current()) {
      return unavailable
    }
    return {
      scout,
      scoutAuthorId: message.author.id,
      verified,
      version: verified.version,
      current: verified.current
    }
  } catch {
    return unavailable
  }
}
