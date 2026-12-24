// Custom build (hq-owner-words, T44): where the RPC finds the service, and the Approve gate leaves its part.
import type { HqOwnerDecision } from './hq-owner-words-attempt'
import type { HqOwnerWordsDeps, HqOwnerWordsService } from './hq-owner-words-types'

let provided: HqOwnerWordsService | null = null

export function provideHqOwnerWords(service: HqOwnerWordsService | null): void {
  provided = service
}

export function getHqOwnerWords(): HqOwnerWordsService | null {
  return provided
}

let decideDraft: HqOwnerWordsDeps['decide'] | null = null

/** The Approve gate keeps the drafts; it hands over how one is decided. */
export function provideHqOwnerWordsDecide(decide: HqOwnerWordsDeps['decide']): void {
  decideDraft = decide
}

export function decideHqOwnerWordsDraft(
  draftId: string,
  outcome: HqOwnerDecision
): 'done' | 'dropped' {
  if (!decideDraft) {
    throw new Error('This Orca cannot decide the request.')
  }
  return decideDraft(draftId, outcome)
}
