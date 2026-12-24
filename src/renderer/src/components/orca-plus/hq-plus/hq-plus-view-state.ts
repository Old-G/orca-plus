// Custom build (hq-plus-ui-v5): where the owner was in HQ+ — scope, right tab, open chat or project,
// unfolded cards, feed scroll — so leaving for Code or HQ and coming back (or a restart) lands on the
// same screen. Kept per window like the panel widths; anything missing or broken falls back.
import type { HqPlusPick } from './HqPlusSession'

const KEY = 'orca-plus.hq-plus-view'
const MAX_EXPANDED = 200

export const HQ_PLUS_VIEW_TABS = [
  'session',
  'report',
  'agents',
  'people',
  // Custom build (B4, 29.11): the notes that lived in the classic HQ.
  'notes',
  'browser'
] as const
export type HqPlusViewTab = (typeof HQ_PLUS_VIEW_TABS)[number]

export const HQ_PLUS_SIDE_BLOCKS = ['waiting', 'weWait', 'tracked', 'people', 'chats'] as const
export type HqPlusSideBlockId = (typeof HQ_PLUS_SIDE_BLOCKS)[number]

export type HqPlusViewState = {
  /** Blocks of the waiting queues the owner folded. */
  foldedSides: HqPlusSideBlockId[]
  /** Custom build (hq-plus-round6): blocks that start folded and the owner opened. */
  openedSides: HqPlusSideBlockId[]
  scope: string | null
  tab: HqPlusViewTab
  chatKey: string | null
  chatFolded: boolean
  wide: boolean
  pick: HqPlusPick | null
  reportPath: string | null
  /** Custom build (hq-plus-round6): the page the Browser tab was on. */
  browserUrl: string | null
  expanded: string[]
  /** Pixels between the feed's bottom edge and the end of the log; null = following the bottom. */
  fromBottom: number | null
}

const INITIAL: HqPlusViewState = {
  scope: null,
  tab: 'session',
  chatKey: null,
  chatFolded: false,
  wide: false,
  pick: null,
  reportPath: null,
  browserUrl: null,
  expanded: [],
  fromBottom: null,
  foldedSides: [],
  openedSides: []
}

let current: HqPlusViewState | null = null

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function readPick(value: unknown): HqPlusPick | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const field = (name: string): string | null => text(Reflect.get(value, name))
  return {
    project: field('project'),
    address: field('address'),
    sessionId: field('sessionId'),
    name: field('name')
  }
}

/** A stored value as a view state, field by field; a bad field keeps its default. */
export function parseHqPlusViewState(raw: unknown): HqPlusViewState {
  if (!raw || typeof raw !== 'object') {
    return { ...INITIAL }
  }
  const get = (name: string): unknown => Reflect.get(raw, name)
  const tab = HQ_PLUS_VIEW_TABS.find((name) => name === get('tab')) ?? INITIAL.tab
  const fromBottom = get('fromBottom')
  const foldedSides = get('foldedSides')
  const openedSides = get('openedSides')
  const expanded = get('expanded')
  return {
    scope: text(get('scope')),
    tab,
    chatKey: text(get('chatKey')),
    chatFolded: get('chatFolded') === true,
    wide: get('wide') === true,
    pick: readPick(get('pick')),
    reportPath: text(get('reportPath')),
    browserUrl: text(get('browserUrl')),
    expanded: Array.isArray(expanded)
      ? expanded.filter((id): id is string => typeof id === 'string').slice(-MAX_EXPANDED)
      : [],
    foldedSides: Array.isArray(foldedSides)
      ? HQ_PLUS_SIDE_BLOCKS.filter((id) => foldedSides.includes(id))
      : [],
    openedSides: Array.isArray(openedSides)
      ? HQ_PLUS_SIDE_BLOCKS.filter((id) => openedSides.includes(id))
      : [],
    fromBottom:
      typeof fromBottom === 'number' && Number.isFinite(fromBottom) && fromBottom > 0
        ? fromBottom
        : null
  }
}

export function readHqPlusViewState(): HqPlusViewState {
  if (current) {
    return current
  }
  try {
    const stored = localStorage.getItem(KEY)
    current = parseHqPlusViewState(stored ? JSON.parse(stored) : null)
  } catch {
    current = { ...INITIAL }
  }
  return current
}

function persist(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // Why: a window without storage keeps the view until it closes.
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null

/** Merges into the remembered view; the memory copy is immediate, the stored one follows shortly. */
export function saveHqPlusViewState(patch: Partial<HqPlusViewState>): void {
  current = { ...readHqPlusViewState(), ...patch }
  if (writeTimer) {
    clearTimeout(writeTimer)
  }
  writeTimer = setTimeout(() => {
    writeTimer = null
    persist()
  }, 300)
}

/** Writes now — on leaving the screen or the window closing. */
export function flushHqPlusViewState(): void {
  if (writeTimer) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  if (current) {
    persist()
  }
}
