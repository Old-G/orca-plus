// Where the RPC finds the send. Apart from it: the RPC also runs in a plain Node process, without electron.
import type { HqCardToProject } from './hq-card-to-project'

let provided: HqCardToProject | null = null

export function provideHqCardToProject(actions: HqCardToProject | null): void {
  provided = actions
}

export function getHqCardToProject(): HqCardToProject | null {
  return provided
}
