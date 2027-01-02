import { TOP_LEVEL_VIEWS, type TopLevelView } from './ui-chrome-types'

const TOP_LEVEL_VIEW_LOOKUP: ReadonlySet<string> = new Set(TOP_LEVEL_VIEWS)

export function isTopLevelView(value: unknown): value is TopLevelView {
  // Reject inherited prototype keys from corrupt sidecars or they can blank the main surface.
  return typeof value === 'string' && TOP_LEVEL_VIEW_LOOKUP.has(value)
}
