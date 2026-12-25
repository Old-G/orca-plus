// Where the RPC finds the send. Apart from it: the RPC also runs in a plain Node process, without electron.
import type { HqProjectLeadState, HqSendToProjectResult } from '../../shared/hq-send-to-project'

export type HqCardToProject = {
  send: (slug: unknown, chosen: unknown) => Promise<HqSendToProjectResult>
  states: (slugs: unknown, chosen: unknown) => Promise<HqProjectLeadState[]>
}

let provided: HqCardToProject | null = null

export function provideHqCardToProject(actions: HqCardToProject | null): void {
  provided = actions
}

export function getHqCardToProject(): HqCardToProject | null {
  return provided
}
