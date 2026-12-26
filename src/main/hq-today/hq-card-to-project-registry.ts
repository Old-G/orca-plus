// Where the RPC finds the send. Apart from it: the RPC also runs in a plain Node process, without electron.
import type { cardPartsActions } from './hq-card-parts'
import type { HqCardToProject } from './hq-card-to-project'

type HqCardPartsActions = ReturnType<typeof cardPartsActions>

let provided: HqCardToProject | null = null

export function provideHqCardToProject(actions: HqCardToProject | null): void {
  provided = actions
}

export function getHqCardToProject(): HqCardToProject | null {
  return provided
}

let providedParts: HqCardPartsActions | null = null

export function provideHqCardParts(actions: HqCardPartsActions | null): void {
  providedParts = actions
}

export function getHqCardParts(): HqCardPartsActions | null {
  return providedParts
}
