// Custom build (chat-retention): `orca-plus-chat-retention.json` in the profile, which an app opened
// from Finder reads where it reads no shell environment; and the external archive's index.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  agentSessionProofFilesStand,
  readAgentSessionProofFile,
  type AgentSessionProofFile
} from '../../runtime/agent-session/records/agent-session-forget-proof'

export const CHAT_RETENTION_SETTINGS_FILE = 'orca-plus-chat-retention.json'

export type ChatRetentionSettings = {
  /** Off until the file says true: deleting chats is for good. */
  enabled: boolean
  /** Absolute path of a JSON file mapping session id to `<epoch>:<last_sequence>` archived. */
  archiveIndex: string | null
}

/** Throws on a file it cannot understand, so a typo never deletes what it meant to keep. */
export function readChatRetentionSettings(userData: string): ChatRetentionSettings {
  let text: string
  try {
    text = readFileSync(join(userData, CHAT_RETENTION_SETTINGS_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { enabled: false, archiveIndex: null }
    }
    throw error
  }
  const saved: unknown = JSON.parse(text)
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
    throw new Error(`${CHAT_RETENTION_SETTINGS_FILE} is not an object`)
  }
  const { enabled = false, archiveIndex = null, ...unknown } = saved as Record<string, unknown>
  if (
    typeof enabled !== 'boolean' ||
    !(archiveIndex === null || (typeof archiveIndex === 'string' && archiveIndex)) ||
    Object.keys(unknown).length > 0
  ) {
    throw new Error(`${CHAT_RETENTION_SETTINGS_FILE} has a setting this build does not know`)
  }
  return { enabled, archiveIndex }
}

/** One run's settings: its files are fixed when the run starts, and the run goes off once either changes. */
export function chatRetentionSwitch(userData: string): {
  enabled: () => boolean
  archiveIndex: string | null
  files: readonly AgentSessionProofFile[]
} {
  // Before they are read for use, so a change in between is never taken for what was read.
  const settings = readAgentSessionProofFile(join(userData, CHAT_RETENTION_SETTINGS_FILE))
  const { enabled, archiveIndex } = readChatRetentionSettings(userData)
  const files =
    enabled && archiveIndex ? [readAgentSessionProofFile(archiveIndex), settings] : [settings]
  return { enabled: () => enabled && agentSessionProofFilesStand(files), archiveIndex, files }
}

export type ChatArchiveCheck = (
  sessionId: string,
  head: { epoch: string | null; lastSequence: number } | undefined
) => boolean

/** A chat not copied in from an older Orca never passes: its history and queue are still unknown.
 *  Of the rest, with no index every chat passes; with one that can't be read, none does. */
export function loadChatArchiveCheck(archiveIndex: string | null): ChatArchiveCheck {
  const converted: ChatArchiveCheck = (_sessionId, head) => typeof head?.epoch === 'string'
  if (!archiveIndex) {
    return converted
  }
  let marks: Record<string, unknown> = {}
  try {
    const saved: unknown = JSON.parse(readFileSync(archiveIndex, 'utf8'))
    marks = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
  } catch (error) {
    console.warn('[chat-retention] the archive index cannot be read, keeping every chat', error)
    return () => false
  }
  return (sessionId, head) =>
    converted(sessionId, head) &&
    (head!.lastSequence === 0 || marks[sessionId] === `${head!.epoch}:${head!.lastSequence}`)
}
