// Custom build (hq-plus-ui-v5): what «To work» reads of a request, and what the owner typed on it.
import { hqCardFromThread } from '../../../../../shared/hq-card-from-thread'
import { hqThreadMessageIds } from '../../../../../shared/hq-dm-burst-parts'
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntake } from '../../../../../shared/hq-slack-intake'
import { readHqSlackRequestRef } from '../../../../../shared/hq-slack-request-bell'
import type { HqSlackScoutDraft } from '../../../../../shared/hq-slack-scout'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { hqPlusSaid } from '../../../../../shared/hq-plus-said'
import { useAppStore } from '@/store'
import { hqRepoOfWorktree, hqRouteChatValue } from '../pulse-bell/hq-route-targets'
import { heldHqDrafts } from './hq-card-settling'

export type HqPlusTakeRequest = {
  title: string
  author: string
  text: string
  repoId: string | null
  draft: HqSlackScoutDraft | null
  /** Custom build (hq-plus-cards): a person's answer, sent to the chat and project the owner picks. */
  reply?: HqWaitingReplyRef
  /** The chat picked at first: the one that asked, for an answer. */
  chat?: string
  /** Custom build (hq-intake-thread): a Slack thread read whole — `text` holds it, the rest goes along. */
  thread?: HqIntake
}

/** Custom build (hq-plus-instant): the panel closes on the click; what he chose and typed waits here
 *  for a send that is refused. `refId`: the request it was typed for. */
type TakeDraft = {
  refId: string | null
  repoId: string | null
  chat: string
  text: string
  /** The request as it was read, to tell his edit from it. */
  read: string
  note: string
  kind: string
  why: string
}
export const takeDrafts = heldHqDrafts<TakeDraft>()

export async function loadHqPlusTakeRequest(
  item: PulseInboxItem
): Promise<HqPlusTakeRequest | null> {
  if (isIncomingReview(item)) {
    return null
  }
  if (item.kind === HQ_WAITING_REPLY_KIND) {
    const reply = readHqWaitingReplyRef(item.refId)
    return reply
      ? {
          title: reply.question || item.title,
          author: reply.author,
          text: hqPlusSaid(reply.reply, reply.author).text,
          repoId: hqRepoOfWorktree(useAppStore.getState(), reply.worktreeId),
          draft: null,
          reply,
          chat: reply.sessionId ? hqRouteChatValue(reply.sessionId) : undefined
        }
      : null
  }
  if (item.kind === HQ_INTAKE_KIND) {
    const intake = readHqIntake(item.refId)
    if (!intake) {
      return null
    }
    // Custom build (hq-intake-thread, owner 03.11): the chat gets the thread whole and its links, not
    // the person's last lines; Slack unread, the card's own text goes as before.
    const whole =
      !intake.conversationId && intake.threadTs
        ? await window.api.pulseBell
            .intakeThread(intake.channel, intake.threadTs, hqThreadMessageIds(intake))
            .catch(() => null)
        : null
    const card = hqCardFromThread(intake, whole)
    return {
      title: item.title,
      author: intake.author,
      text: card.text,
      repoId: intake.repoId,
      draft: null,
      ...(card === intake ? {} : { thread: card })
    }
  }
  const ref = readHqSlackRequestRef(item.refId)
  if (!ref) {
    return null
  }
  const [drafts, pages] = await Promise.all([
    window.api.hqProjects.slackDrafts(),
    window.api.hqProjects.list()
  ])
  const draft = drafts.ok ? (drafts.drafts.find((entry) => entry.id === ref.id) ?? null) : null
  if (!draft) {
    return null
  }
  const page = pages.ok ? pages.pages.find((entry) => entry.slug === draft.project) : undefined
  return {
    title: item.title,
    author: draft.author,
    text: draft.description || draft.quote || draft.title,
    repoId: page?.repoId ?? null,
    draft
  }
}

export function repoName(repoId: string | null): string | null {
  return useAppStore.getState().repos.find((repo) => repo.id === repoId)?.displayName ?? null
}

/** The HQ page slug of a project, so a new chat for a scout request can go the classic way. */
export async function slugOfRepo(repoId: string): Promise<string | null> {
  const pages = await window.api.hqProjects.list()
  return pages.ok ? (pages.pages.find((page) => page.repoId === repoId)?.slug ?? null) : null
}
