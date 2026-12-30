import type { HqIntake } from './hq-slack-intake'

export type HqDmBurstDraft = Pick<
  HqIntake,
  | 'channel'
  | 'ts'
  | 'threadTs'
  | 'authorSlackId'
  | 'author'
  | 'venue'
  | 'text'
  | 'links'
  | 'files'
  | 'at'
  | 'via'
  | 'directRequest'
  | 'more'
  | 'dmParts'
  | 'dmSeenAt'
  | 'dmEditedAt'
  | 'ownerSpoke'
  | 'ownerAnswered'
  | 'lastAt'
> & {
  /** The owner's own messages seen in this DM, with their thread root (null: top level); not drafts. */
  permalink?: string | null
  /** This line joined a card by meaning (hq-one-case). */
  joined?: true
  ownerReplies?: HqDmOwnerReply[]
  /** Both sides of this DM as the reader saw it, to tell an answer from closing words; never saved. */
  talk?: readonly HqDmTalkLine[]
}

export type HqDmTalkLine = {
  ts: string
  at: number
  root: string | null
  mine: boolean
  /** Typed by the owner himself, not posted in his name by an agent or an app. */
  hand?: boolean
  text: string
}

export type HqDmOwnerReply = { at: number; root: string | null; text?: string }

export function hqDmThreadKey(channel: string, root: string | null | undefined): string {
  return `${channel}|${root ?? ''}`
}

export function hqIsDirectDm(draft: HqDmBurstDraft): boolean {
  return draft.directRequest === true && draft.venue === 'dm'
}

export const HQ_DM_QUIET_MS = 30_000
export const HQ_DM_WAIT_MAX_MS = 90_000

/** A late search result can be the middle of the thought. The oldest observation caps the wait. */
export function hqDmReadyAt(card: HqDmBurstDraft): number {
  const parts = card.dmParts ?? [{ length: card.text.length, at: card.at, dmSeenAt: card.dmSeenAt }]
  if (!hqIsDirectDm(card) || parts.every((part) => part.length > 160)) {
    return card.at
  }
  const seen = parts.map((part) => part.dmSeenAt ?? part.at)
  return Math.min(Math.max(...seen) + HQ_DM_QUIET_MS, Math.min(...seen) + HQ_DM_WAIT_MAX_MS)
}

export function hqDmParts<T extends HqDmBurstDraft>(card: T): (T & { joined?: true })[] {
  if (!card.dmParts) {
    return [card]
  }
  const { dmParts, more: _more, lastAt: _last, ...rest } = card
  let start = 0
  return dmParts.map(({ length, ...part }) => {
    const text = card.text.slice(start, start + length)
    start += length + 1
    return { ...rest, ...part, text } as unknown as T & { joined?: true }
  })
}

/** The card's own messages in the thread it is shown with. */
export function hqThreadMessageIds(card: HqIntake): string[] {
  return hqDmParts(card).flatMap((part) =>
    part.threadTs === card.threadTs ? [part.ts, ...(part.more ?? [])] : []
  )
}

/** Whether a line joined the card by meaning (hq-one-case): it may stand past any cut of the text. */
export function hqHasJoined(card: Pick<HqIntake, 'dmParts'>): boolean {
  return card.dmParts?.some((part) => part.joined) ?? false
}

export function hqJoinDm<T extends HqDmBurstDraft>(burst: T[]): T {
  const {
    ownerReplies: _owner,
    talk: _talk,
    joined: _joined,
    dmEditedAt: _edited,
    ...head
  } = burst[0]
  if (burst.length === 1) {
    return head as unknown as T
  }
  return {
    ...head,
    text: burst.map((draft) => draft.text).join('\n'),
    links: [...new Set(burst.flatMap((draft) => draft.links))],
    files: [...new Set(burst.flatMap((draft) => draft.files))],
    ...(burst.some((draft) => draft.ownerSpoke) ? { ownerSpoke: true } : {}),
    more: [...new Set(burst.flatMap((draft) => [draft.ts, ...(draft.more ?? [])]))].slice(1),
    dmParts: burst.map(
      ({ ts, at, dmSeenAt, text, links, files, permalink, more, threadTs, joined }) => ({
        ts,
        at,
        dmSeenAt,
        length: text.length,
        links,
        files,
        permalink: permalink ?? null,
        ...((threadTs ?? null) !== (head.threadTs ?? null) ? { threadTs: threadTs ?? null } : {}),
        ...(joined ? { joined } : {}),
        ...(more?.length ? { more } : {})
      })
    ),
    lastAt: Math.max(...burst.map((draft) => draft.lastAt ?? draft.at))
  } as unknown as T
}
