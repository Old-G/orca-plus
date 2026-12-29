// Custom build (hq-owner-words, T44): where the RPC finds the service, and the Approve gate leaves its part.
import type { HqOwnerDecision, HqPhonePress } from './hq-owner-words-attempt'
import type { PhoneDraftChats } from '../orca-plus/outgoing-approval/phone-draft-send'
import type { HqOwnerWordsDeps, HqOwnerWordsService } from './hq-owner-words-types'

let provided: HqOwnerWordsService | null = null

export function provideHqOwnerWords(service: HqOwnerWordsService | null): void {
  provided = service
}

export function getHqOwnerWords(): HqOwnerWordsService | null {
  return provided
}

let draftChats: PhoneDraftChats | null = null

/** What a phone's «Send via HQ» opens its chat with. */
export function providePhoneDraftChats(chats: PhoneDraftChats): void {
  draftChats = chats
}

export function getPhoneDraftChats(): PhoneDraftChats | null {
  return draftChats
}

type DraftDecisions = Pick<HqOwnerWordsDeps, 'decide' | 'undecided' | 'phoneHolds'>
let drafts: DraftDecisions | null = null

/** The Approve gate keeps the drafts; it hands over how one is decided and whether it still waits. */
export function provideHqOwnerWordsDrafts(decisions: DraftDecisions): void {
  drafts = decisions
}

function draftDecisions(): DraftDecisions {
  if (!drafts) {
    throw new Error('This Orca cannot decide the request.')
  }
  return drafts
}

export const decideHqOwnerWordsDraft = (
  draftId: string,
  outcome: HqOwnerDecision
): 'done' | 'dropped' => draftDecisions().decide(draftId, outcome)

export const undecidedHqOwnerWordsDraft = (draftId: string): boolean =>
  draftDecisions().undecided(draftId)

export const phoneHoldsHqOwnerWordsDraft = (phone: HqPhonePress, draftId: string): boolean =>
  draftDecisions().phoneHolds(phone, draftId)
