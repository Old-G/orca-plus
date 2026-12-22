import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'

/** What a restart must not lose: messages waiting for the owner's own answer, and those he answered. */
export type HqDmTalkState = {
  held: { until: number; card: HqIntake }[]
  /** Message key → the version he answered: an edit after that is news. */
  answered: Record<string, { at: number; version: string }>
}

export type HqDmTalkStore = {
  read: () => HqDmTalkState
  write: (state: HqDmTalkState) => void
}

function parse(raw: string): HqDmTalkState {
  const saved = JSON.parse(raw) as { held?: unknown; answered?: unknown } | null
  const held = (Array.isArray(saved?.held) ? saved.held : []).flatMap(
    (row: { until?: unknown; card?: unknown } | null) => {
      const card = readHqIntake(JSON.stringify(row?.card ?? null))
      return card && typeof row?.until === 'number' ? [{ until: row.until, card }] : []
    }
  )
  const answered = Object.entries(saved?.answered ?? {}).filter(
    (entry): entry is [string, { at: number; version: string }] =>
      typeof entry[1]?.at === 'number' && typeof entry[1]?.version === 'string'
  )
  return { held, answered: Object.fromEntries(answered) }
}

/** `pathNow`: one file per Slack account, so nobody's messages show up under another one. */
export function hqDmTalkFile(pathNow: () => string): HqDmTalkStore {
  let state: HqDmTalkState | null = null
  let loaded = ''
  return {
    read: () => {
      const path = pathNow()
      if (path !== loaded) {
        state = null
        loaded = path
      }
      if (!state) {
        try {
          state = parse(readFileSync(path, 'utf8'))
        } catch {
          state = { held: [], answered: {} }
        }
      }
      return state
    },
    write: (next) => {
      const path = pathNow()
      state = next
      loaded = path
      try {
        // Why 0600: it holds people's words. Why the rename: a crash mid-write must not lose them.
        writeFileSync(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 })
        renameSync(`${path}.tmp`, path)
      } catch (error) {
        console.warn('[hq-slack-intake] the waiting messages were not saved:', error)
      }
    }
  }
}
