// Custom build (phone-hq-cards): which work an open card belongs to on the phone's HQ view.
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { HQ_REMIND_KIND } from '../../../src/shared/hq-remind'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef
} from '../../../src/shared/hq-waiting-reply-bell'

function waitingOf({ inbox, entry }: HqPlusCard): string | null {
  if (inbox?.kind === HQ_WAITING_REPLY_KIND) {
    return readHqWaitingReplyRef(inbox.refId)?.waitingId ?? null
  }
  if (inbox?.kind === HQ_REMIND_KIND) {
    return inbox.refId
  }
  return entry?.refKind === 'waiting' ? entry.refId : null
}

/** The one work a card stands on: by its decision, then by its question, then by its chat. */
export function headquartersWorkOf(
  row: HqPlusCard,
  works: readonly HeadquartersCard[]
): HeadquartersCard | undefined {
  const waiting = waitingOf(row)
  const chat = row.sessionId
  return (
    works.find((work) => work.decisions.some((d) => d.id === row.id)) ??
    (waiting ? works.find((work) => work.questions.some((q) => q.id === waiting)) : undefined) ??
    (chat
      ? (works.find((work) => work.lead === chat) ??
        works.find((work) => work.members.includes(chat)))
      : undefined)
  )
}
