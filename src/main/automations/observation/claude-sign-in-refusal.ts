// Custom build (sign-in-catch-up): a run Claude turned away at the sign-in, and the proof from its
// transcript that no model was called — the only runs that are safe to start again.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { CLAUDE_SYNTHETIC_MODEL } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'

export type ClaudeRunModelUse =
  | { kind: 'none'; refusedAt: number }
  /** A model answered, so the run may have done part of its work. */
  | { kind: 'ran' }
  /** No such file: it can never be proven. */
  | { kind: 'missing' }
  | { kind: 'unknown' }

type TranscriptRow = {
  type?: unknown
  timestamp?: unknown
  error?: unknown
  isApiErrorMessage?: unknown
  message?: { model?: unknown } | null
}

export async function readClaudeRunModelUse(
  transcriptPath: string,
  since: number
): Promise<ClaudeRunModelUse> {
  const input = createReadStream(transcriptPath, { encoding: 'utf8' })
  let refusedAt: number | null = null
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes('"assistant"')) {
        continue
      }
      const row = JSON.parse(line) as TranscriptRow
      if (row.type !== 'assistant') {
        continue
      }
      const writtenAt = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
      if (Number.isNaN(writtenAt)) {
        return { kind: 'unknown' }
      }
      if (writtenAt < since) {
        continue
      }
      if (row.message?.model !== CLAUDE_SYNTHETIC_MODEL) {
        return { kind: 'ran' }
      }
      if (row.error === 'authentication_failed' && row.isApiErrorMessage === true) {
        refusedAt = Math.max(refusedAt ?? 0, writtenAt)
      }
    }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unknown' }
  } finally {
    input.destroy()
  }
  return refusedAt === null ? { kind: 'unknown' } : { kind: 'none', refusedAt }
}

/** When the run's own part of its transcript begins: a reused session holds earlier runs too. */
export function claudeRunTranscriptSince(
  run: Pick<AutomationRun, 'launchedAt' | 'startedAt' | 'createdAt'>
): number {
  return run.launchedAt ?? run.startedAt ?? run.createdAt
}

/** Adds what the scheduler needs to start a run again that Claude turned away at the sign-in. */
export async function withClaudeSignInRefusal(
  observation: AutomationRunCompletionObservation,
  run: AutomationRun,
  /** The account active while the run was watched. */
  accountId: string | null,
  rows: readonly AgentStatusIpcPayload[]
): Promise<AutomationRunCompletionObservation> {
  if (observation.blockedReason !== 'agent-sign-in-prompt') {
    return observation
  }
  // Why: a remote pane signs in and writes its transcript on its own host, so nothing here is proof.
  const transcriptPath = rows.find(
    (row) => row.agentType === 'claude' && !row.connectionId && row.providerSession?.transcriptPath
  )?.providerSession?.transcriptPath
  if (!transcriptPath) {
    return observation
  }
  const use = await readClaudeRunModelUse(transcriptPath, claudeRunTranscriptSince(run))
  return {
    ...observation,
    signInRefusal: {
      accountId,
      at: use.kind === 'none' ? use.refusedAt : Date.now(),
      transcriptPath,
      ...(use.kind === 'ran' || use.kind === 'missing' ? { settled: true as const } : {})
    }
  }
}
