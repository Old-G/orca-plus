// Custom build (hq-waiting-by-meaning): whether a DM message can be seen without the waiting it stood near.
import { hqDmParts } from '../../shared/hq-dm-burst-parts'
import { HQ_INTAKE_KIND, hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'
import type { HqDmTalkState } from './hq-dm-owner-talk-store'
import { HQ_SLACK_DM_WATCH_MS } from './hq-slack-waiting-cadence'
import type { HqMessageCard } from './hq-waiting-let-go'

export function hqSlackAccount(): string {
  const metadata = getSlackReaderMetadata()
  return `${metadata?.teamId ?? 'none'}-${metadata?.user.id ?? 'none'}`
}

type Inbox = {
  pulseListInbox: (
    includeDone: boolean,
    filter: { kind: string; since?: number }
  ) => PulseInboxItem[]
}

/** Why cards the owner closed count: he has seen the message there. One the reader took down does not. */
export function hqMessageCards(inbox: Inbox, talk: HqDmTalkState, now: number): HqMessageCard {
  const shown = new Set(Object.keys(talk.answered))
  for (const item of [
    ...inbox.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since: now - HQ_SLACK_DM_WATCH_MS }),
    ...inbox.pulseListInbox(false, { kind: HQ_INTAKE_KIND })
  ]) {
    const card = item.doneAction === 'gone' ? null : readHqIntake(item.refId)
    if (card) {
      for (const part of [card, ...hqDmParts(card)]) {
        for (const ts of [part.ts, ...(part.more ?? [])]) {
          shown.add(hqIntakeKey({ channel: card.channel, ts }))
        }
      }
    }
  }
  const held = new Set(talk.held.map(({ card }) => hqIntakeKey(card)))
  return (channel, ts) => {
    const key = hqIntakeKey({ channel, ts })
    return shown.has(key) ? 'shown' : held.has(key) ? 'held' : null
  }
}
