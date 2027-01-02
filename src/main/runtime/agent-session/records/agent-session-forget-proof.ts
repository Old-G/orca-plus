import { statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type Database from '../../../sqlite/sync-database'
import {
  readJournalChatRetention,
  type JournalChatRetentionHead
} from '../../../native-chat/agent-session-journal/chat-reads/journal-chat-retention-read'

/** Which version of a file was read; none when it was not there. */
export type AgentSessionProofFile = { file: string; version: string | null }

/** What an unattended delete was allowed by: the files it read and each chat's journal head. */
export type AgentSessionForgetProof = {
  files: readonly AgentSessionProofFile[]
  heads: readonly (readonly [sessionId: string, head: JournalChatRetentionHead])[]
}

export function readAgentSessionProofFile(file: string): AgentSessionProofFile {
  try {
    // Not its contents: the writer asks this while every chat's writes wait.
    const { ino, size, mtimeNs } = statSync(file, { bigint: true })
    return { file, version: `${ino}:${size}:${mtimeNs}` }
  } catch {
    return { file, version: null }
  }
}

export const agentSessionProofFilesStand = (files: readonly AgentSessionProofFile[]): boolean =>
  files.every(
    ({ file, version }) => version !== null && readAgentSessionProofFile(file).version === version
  )

/** Asked inside the deletion's transaction: the request may have waited since the last check. */
export function agentSessionForgetProofStands(
  db: Database.Database,
  sessionIds: readonly string[],
  { files, heads }: AgentSessionForgetProof
): boolean {
  const now = new Map(readJournalChatRetention(db, sessionIds))
  const seen = new Map(heads)
  return (
    sessionIds.every((id) => seen.has(id) && isDeepStrictEqual(now.get(id), seen.get(id))) &&
    agentSessionProofFilesStand(files)
  )
}
