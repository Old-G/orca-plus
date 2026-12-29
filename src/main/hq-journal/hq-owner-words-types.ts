// Custom build (hq-owner-words, T44): what carries the owner's words to a chat, and what it needs of Orca+.
import type {
  HqJournalEntry,
  HqJournalInput,
  HqJournalQuery,
  HqJournalRecordResult
} from '../../shared/hq-journal'
import type { PermissionTurnState } from '../orca-plus/outgoing-approval/outgoing-permission-delivery'
import type { HqOwnerDecision, HqPhonePress, WordsStanding } from './hq-owner-words-attempt'

export type HqOwnerWords = {
  entryId: string
  text: string
  /** Approve / Reject pressed with the words on a request no chat made. */
  outcome?: HqOwnerDecision
  /** The chat «To chat» already opened about this card. */
  chat?: string
  /** The phone that pressed; absent for the Mac. */
  phone?: HqPhonePress
  /** Called when the phone's words wait in a busy chat's queue; the answer settles once it takes them. */
  queued?: () => void
}

export type HqOwnerWordsResult = {
  address: string | null
  recorded: HqJournalRecordResult
  /** Where the words went; absent for a button's answer, which only settles the card. */
  chat?: { sessionId: string; name: string | null; started: boolean }
}

export type HqOwnerWordsDeps = {
  pulse: {
    getEntry: (id: string) => HqJournalEntry | null
    list: (query: HqJournalQuery) => HqJournalEntry[]
    record: (inputs: readonly HqJournalInput[]) => HqJournalRecordResult
  }
  /** The chat that goes on with this one's work now; null when none does. */
  successor: (sessionId: string) => string | null
  /** The chats with a tab open; null while that cannot be told. */
  openTabs: () => ReadonlySet<string> | null
  /** Whether the chat's folder is still there to start it in. */
  canStart: (sessionId: string) => boolean
  /** Opens an empty chat in the project's workspace, HQ's when it has none; throws with the reason. */
  open: (project: string | null) => Promise<string>
  /** Names a chat `open` made and sets its permission; safe to repeat. */
  prepare: (sessionId: string, name: string) => Promise<void>
  /** `refused`: proven that this id brought the chat nothing; `unsure`: refused, but it may have;
   *  `unavailable`: the chat host cannot be asked now. */
  deliver: (
    sessionId: string,
    prompt: string,
    operationId: string
  ) => Promise<'taken' | 'refused' | 'unsure' | 'unavailable'>
  /** Has the chat take that message only while `holds`, asked as it takes it; null: no condition. */
  onlyWhile: (operationId: string, holds: (() => boolean) | null) => void
  /** Closes a chat opened for a phone's words that never came, unless it took some message. */
  closeUntouched: (sessionId: string) => Promise<unknown>
  state: (sessionId: string, operationId: string, budgetMs: number) => Promise<PermissionTurnState>
  withdraw: (sessionId: string, operationId: string) => Promise<boolean>
  /** What the chat's host says of a message sent earlier; reads only. */
  standing: (sessionId: string, operationId: string) => Promise<WordsStanding>
  /** Decides the request's draft if it still waits; how it stands then: `dropped` is rejected. */
  decide: (draftId: string, outcome: HqOwnerDecision) => 'done' | 'dropped'
  /** Whether the request's draft still waits: its card closes only on a later sync. */
  undecided: (draftId: string) => boolean
  /** Whether that phone may still decide this draft as it saw it; asked before each try and as the chat takes it. */
  phoneHolds: (phone: HqPhonePress, draftId: string) => boolean
  name: (sessionId: string) => string | null
  newOperationId: () => string
  now: () => number
  /** The pause before the same words are tried again. */
  wait: () => Promise<void>
}

export type HqOwnerWordsService = {
  answer: (words: HqOwnerWords) => Promise<HqOwnerWordsResult>
  /** Whether his decision on this draft is on its way to a chat with his note; no other may be taken. */
  deciding: (draftId: string) => boolean
  /** After a start: carries on the answers the last run did not finish. */
  resume: () => void
}
