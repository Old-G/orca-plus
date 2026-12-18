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
  | 'lastAt'
> & {
  /** The owner's own messages seen in this DM, with their thread root (null: top level); not drafts. */
  permalink?: string | null
  ownerReplies?: HqDmOwnerReply[]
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

/** Only an unfinished short line needs time for the rest of the thought. */
export function hqDmReadyAt(card: HqDmBurstDraft): number {
  const lastLength = card.dmParts?.at(-1)?.length ?? card.text.length
  if (!hqIsDirectDm(card) || lastLength > 160) {
    return card.at
  }
  return Math.min((card.lastAt ?? card.at) + HQ_DM_QUIET_MS, card.at + HQ_DM_WAIT_MAX_MS)
}

export function hqDmParts<T extends HqDmBurstDraft>(card: T): T[] {
  if (!card.dmParts) {
    return [card]
  }
  const { dmParts, more: _more, lastAt: _last, ...rest } = card
  let start = 0
  return dmParts.map(({ length, ...part }) => {
    const text = card.text.slice(start, start + length)
    start += length + 1
    return { ...rest, ...part, text } as unknown as T
  })
}

export function hqJoinDm<T extends HqDmBurstDraft>(burst: T[]): T {
  const { ownerReplies: _owner, ...head } = burst[0]
  if (burst.length === 1) {
    return head as unknown as T
  }
  return {
    ...head,
    text: burst.map((draft) => draft.text).join('\n'),
    links: [...new Set(burst.flatMap((draft) => draft.links))],
    files: [...new Set(burst.flatMap((draft) => draft.files))],
    more: [...new Set([...(head.more ?? []), ...burst.slice(1).map((draft) => draft.ts)])],
    ...(!head.more?.length
      ? {
          dmParts: burst.map(({ ts, at, text, links, files, permalink }) => ({
            ts,
            at,
            length: text.length,
            links,
            files,
            permalink: permalink ?? null
          }))
        }
      : {}),
    lastAt: Math.max(...burst.map((draft) => draft.lastAt ?? draft.at))
  } as unknown as T
}
