import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type Database from '../../../sqlite/sync-database'
import {
  readJournalChatRetention,
  type JournalChatRetentionHead
} from '../../../native-chat/agent-session-journal/chat-reads/journal-chat-retention-read'

/** A file as it was read; no digest when it could not be. */
export type AgentSessionProofFile = { file: string; digest: string | null }

/** What an unattended delete was allowed by: the files it read and each chat's journal head. */
export type AgentSessionForgetProof = {
  files: readonly AgentSessionProofFile[]
  heads: readonly (readonly [sessionId: string, head: JournalChatRetentionHead])[]
}

export function readAgentSessionProofFile(file: string): AgentSessionProofFile {
  try {
    return { file, digest: createHash('sha256').update(readFileSync(file)).digest('hex') }
  } catch {
    return { file, digest: null }
  }
}

export const agentSessionProofFilesStand = (files: readonly AgentSessionProofFile[]): boolean =>
  files.every(
    ({ file, digest }) => digest !== null && readAgentSessionProofFile(file).digest === digest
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
