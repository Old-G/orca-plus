// What we wait for from people, and what HQ+ does with one: shared by the Board, Map and People.
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import type { HqPlusLinkClick } from './hq-plus-link-open'

export type HqPlusOtherWait = {
  id: string
  who: string | null
  title: string
  /** What was saved with it: the message, the source line. */
  detail: string | null
  /** The thread or link it came from. */
  link: string | null
  project: string | null
  at: number
  /** The chat that asked, when there is one. */
  sessionId: string | null
  /** Custom build (hq-plus-round6): the tags HQ+ keeps in the detail; `detail` is the rest. */
  rawDetail: string | null
  task: string | null
  snoozedUntil: number | null
  checked: string | null
  /** Custom build (hq-plus-cards): the open card of this waiting's answer; the row then leads to it. */
  answer?: HqPlusCard | null
}

export type HqPlusQueueActions = {
  hqWorktreeId: string | null
  now: number
  onJump: (card: HqPlusCard) => void
  openChat: (sessionId: string | null, draft?: string | null) => (() => void) | null
  onChanged: () => void
  /** Custom build (hq-plus-round6): a link opens in HQ+'s Browser tab. */
  openLink: (url: string, event?: HqPlusLinkClick) => void
}
