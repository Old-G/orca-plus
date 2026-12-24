// The filter of HQ+'s project feed, kept per viewer.
import {
  isHqPlusProjectFilter,
  type HqPlusProjectFilter
} from '../../../../../shared/hq-plus-project-cards'

const PROJECT_FILTER_KEY = 'orca-plus.hq-plus-project-filter'

export function readHqPlusProjectFilter(): HqPlusProjectFilter {
  try {
    const stored = localStorage.getItem(PROJECT_FILTER_KEY)
    return isHqPlusProjectFilter(stored) ? stored : 'all'
  } catch {
    return 'all'
  }
}

export function saveHqPlusProjectFilter(filter: HqPlusProjectFilter): void {
  try {
    localStorage.setItem(PROJECT_FILTER_KEY, filter)
  } catch {
    // Why: a window without storage keeps the choice until it closes.
  }
}
