// Whether a DM can be the answer to a waiting: the person, the thread, the time, and no other work named.
import { hqDmRefConflict } from '../../shared/hq-dm-burst-topic'
import { parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export type HqDmWaiting = Pick<PulseWaiting, 'sourceRef' | 'createdAt' | 'title' | 'detail'> & {
  author: string | null
  sentMessageId?: string | null
}

export function hqMayAnswerDm(card: HqIntakeDraft, waiting: HqDmWaiting): boolean {
  if (waiting.author && waiting.author !== card.authorSlackId) {
    return false
  }
  const thread = parseSlackThreadRef(waiting.sourceRef)
  if (thread ? thread.channel !== card.channel : !!waiting.sourceRef || !waiting.author) {
    return false
  }
  const after = Math.min(waiting.createdAt, thread ? Number(thread.threadTs) * 1000 : Infinity)
  if ((card.lastAt ?? card.at) < after) {
    return false
  }
  if (thread && thread.threadTs === card.threadTs) {
    return true
  }
  return !hqDmRefConflict(
    [waiting.title, waiting.detail].join('\n'),
    [card.text, ...card.links].join('\n')
  )
}
