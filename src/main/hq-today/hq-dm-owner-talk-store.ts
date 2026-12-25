import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'

/** What a restart must not lose: messages waiting for the owner's own answer, and those he answered. */
export type HqDmTalkState = {
  held: { until: number; card: HqIntake }[]
  /** Message key → the version he answered: an edit after that is news. */
  answered: Record<string, { at: number; version: string }>
  /** Remarks of his own conversation, left without a card (hq-one-case); the same rule for an edit. */
  talked?: Record<string, { at: number; version: string }>
}

export type HqDmTalkStore = {
  read: () => HqDmTalkState
  write: (state: HqDmTalkState) => void
}

type Versions = Record<string, { at: number; version: string }>

function versions(raw: unknown): Versions {
  return Object.fromEntries(
    Object.entries(raw ?? {}).filter(
      (entry): entry is [string, { at: number; version: string }] =>
        typeof entry[1]?.at === 'number' && typeof entry[1]?.version === 'string'
    )
  )
}

function parse(raw: string): HqDmTalkState {
  const saved = JSON.parse(raw) as { held?: unknown; answered?: unknown; talked?: unknown } | null
  const held = (Array.isArray(saved?.held) ? saved.held : []).flatMap(
    (row: { until?: unknown; card?: unknown } | null) => {
      const card = readHqIntake(JSON.stringify(row?.card ?? null))
      return card && typeof row?.until === 'number' ? [{ until: row.until, card }] : []
    }
  )
  const talked = versions(saved?.talked)
  return {
    held,
    answered: versions(saved?.answered),
    ...(Object.keys(talked).length ? { talked } : {})
  }
}

function hqDmTalkFile(path: string): HqDmTalkStore {
  let state: HqDmTalkState | null = null
  return {
    read: () => {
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
      state = next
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

/** One file per Slack account, so nobody's messages show up under another one. */
export function hqDmTalkFiles(folder: string): (account: string) => HqDmTalkStore {
  const stores = new Map<string, HqDmTalkStore>()
  return (account) => {
    const store =
      stores.get(account) ?? hqDmTalkFile(join(folder, `hq-dm-owner-talk-${account}.json`))
    stores.set(account, store)
    return store
  }
}
