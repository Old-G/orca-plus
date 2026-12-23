// Custom build (claude-handoff-launch, T19): Strata 0.19.1+ writes a handoff to the chat's own Claude
// folder, <CLAUDE_CONFIG_DIR>/handoff/<repo>/, when the main checkout holds changes the chat did not make.
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { agentSessionAccountHomePath } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { claudeHandoffFileName, parseClaudeHandoffFile } from '../../shared/claude-handoff-file'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { splitWorktreeId } from '../../shared/worktree/id'

export type ClaudeProfileHandoff = {
  content: string
  /** The workspace the file names: the chat's own or another of its repo. */
  worktreeId: string
  created: string
  modifiedAt: number
}

type ProfileRecord = Pick<AgentSessionRecord, 'provider' | 'location' | 'accountHome'> &
  Partial<Pick<AgentSessionRecord, 'launchedAccount'>>

/** The Claude folders this chat itself ran in, never another chat's; none off this machine. */
export function claudeProfileHomesOf(
  record: ProfileRecord | null | undefined,
  liveHome: string | undefined
): string[] {
  if (
    record?.provider !== 'claude' ||
    record.location.executionHostId !== 'local' ||
    record.location.wslDistro
  ) {
    return []
  }
  // Why three: after an account switch the record names the new folder, the file lies in the old one.
  const homes = [
    liveHome,
    agentSessionAccountHomePath(record.accountHome),
    agentSessionAccountHomePath(record.launchedAccount?.accountHome ?? null)
  ].filter((home): home is string => Boolean(home))
  return [...new Set(homes)]
}

/** Claude's own session id of the chat, which names its handoff; null for another agent's chat. */
export function claudeSessionIdOf(
  record: Pick<AgentSessionRecord, 'providerHandleChain'> | null | undefined
): string | null {
  const head = record?.providerHandleChain.at(-1)?.handle
  return head?.agent === 'claude' ? head.nativeId : null
}

/** The Claude folder a transcript lies in: `<home>/projects/<folder>/<session>.jsonl`. */
export function claudeHomeOfTranscript(transcriptPath: string | undefined): string | null {
  return (
    /^(.+)[\\/]projects[\\/][^\\/]+[\\/][^\\/]+\.jsonl$/.exec(transcriptPath ?? '')?.[1] ?? null
  )
}

async function comparablePath(path: string): Promise<string> {
  return normalizeRuntimePathForComparison(await realpath(path).catch(() => path))
}

async function handoffPaths(home: string, name: string): Promise<string[]> {
  const root = join(home, 'handoff')
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return [
    join(root, name),
    ...entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name, name))
  ]
}

/** The session's handoffs in `homes` whose `workspace` is one of `worktreeIds`; others are ignored. */
export async function readClaudeProfileHandoffs(args: {
  homes: readonly string[]
  sessionId: string
  worktreeIds: readonly string[]
}): Promise<ClaudeProfileHandoff[]> {
  const name = claudeHandoffFileName(args.sessionId)
  if (!name) {
    return []
  }
  const found: ClaudeProfileHandoff[] = []
  for (const home of args.homes) {
    for (const path of await handoffPaths(home, name)) {
      try {
        const modifiedAt = Math.floor((await stat(path)).mtimeMs)
        const content = await readFile(path, 'utf-8')
        const file = parseClaudeHandoffFile(content, args.sessionId)
        const worktreeId = file?.workspace
          ? await worktreeAt(file.workspace, args.worktreeIds)
          : null
        if (file && worktreeId) {
          found.push({ content, worktreeId, created: file.created, modifiedAt })
        }
      } catch {
        // Absent, or being written: the next look finds it.
      }
    }
  }
  return found
}

async function worktreeAt(
  workspace: string,
  worktreeIds: readonly string[]
): Promise<string | null> {
  const wanted = await comparablePath(workspace)
  for (const id of worktreeIds) {
    const path = splitWorktreeId(id)?.worktreePath
    if (path && (await comparablePath(path)) === wanted) {
      return id
    }
  }
  return null
}
