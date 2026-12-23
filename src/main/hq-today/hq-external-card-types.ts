// Custom build: what a ClickUp / mail / GitLab Router card (hq-external-card) is made from and with.
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { CheckFailure } from './hq-external-work-check'
import type { HqOwnMessage } from './hq-own-message'
import type { HqRouterScope } from './hq-router-scope'

/** What a card knows of its source. */
export type HqExternalSource = {
  /** The comment's, letter's or note's own link — the card's key comes from it. */
  link: string
  author: string
  /** The service's id of the author (GitLab: the username); absent when nobody read it. */
  authorId?: string | null
  text: string
  /** The link is our question's: the answer came without its own. */
  linkIsQuestion?: boolean
  /** «DEV-123: title», a letter's subject, «!12 title». */
  label: string | null
  /** A verified parent in the same discussion, visible before this reply. */
  parentText?: string
  sourceAccount?: string
  /** Live for the originating read only. Never serialized on the card. */
  current?: () => boolean
  /** When it was written, ms; 0 unknown. */
  at: number
}

export type HqExternalCardDeps = {
  /** Cards of the intake kind; with `includeDone` the closed ones too. */
  cards: (includeDone: boolean) => readonly Pick<PulseInboxItem, 'id' | 'refId' | 'dedupeKey'>[]
  add: (item: PulseBellInput) => void
  rewrite: (id: string, item: PulseBellInput) => void
  retire?: (id: string) => void
  triage?: (card: HqIntake, current: () => boolean) => Promise<HqIntake | null>
  scopeOf?: (card: HqIntake) => Promise<HqRouterScope | null>
  chatTitle: (chat: string) => string | null
  /** The small model; null when it failed or is not set up. */
  ask: (prompt: string) => Promise<string | null>
  noteCheck: (provider: string, fingerprint: string, reason: CheckFailure | null) => number
  /** Router T1b: the owner, our agents or our accounts wrote it — no card. */
  own?: HqOwnMessage
  now: () => number
  warn?: (message: string) => void
}

/** `check-failed`: the small model did not answer (no card, asked again on the next read). */
export type HqExternalCardOutcome =
  | 'added'
  | 'updated'
  | 'kept'
  | 'not-work'
  | 'check-failed'
  | 'unverified'
  | 'own'
  | 'no-ref'
