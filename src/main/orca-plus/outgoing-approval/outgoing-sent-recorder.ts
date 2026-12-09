// Custom build (hq-request-ledger): what the sent-message hook reports becomes the sending chat's
// message in the request ledger, at the place the call's result names.
import { execFile } from 'node:child_process'
import type { PulseDb } from '../pulse/pulse-db'
import { outgoingSentMessages, readOutgoingSentHook, type RepoOfCwd } from './outgoing-sent-calls'
import { repoOfGitRemote } from './outgoing-sent-glab'
import type { OutgoingSentReport } from './outgoing-gate-http'
import { hqAiTakeReply, hqThreadRootOfReply } from '../../hq-today/hq-ai-marks'

export type OutgoingSentRecorderDeps = {
  db: () => PulseDb
  repoOfCwd: RepoOfCwd
  /** The HQ project of the sending chat, by its workspace or folder; null when HQ knows none. */
  projectOf: (chat: { sessionId: string | null; cwd: string | null }) => Promise<string | null>
  now: () => number
  /** Owner 09.12: a chat's reply in a thread took the thread's root — its 🤖 and, on DONE, its ✅.
   *  Default: the app's ai record (hq-ai-marks). */
  aiTakeReply?: (root: { channel: string; ts: string }, chat: string) => void
}

/** True when the call sent a message and it is in the ledger. */
export async function recordOutgoingSent(
  deps: OutgoingSentRecorderDeps,
  report: OutgoingSentReport
): Promise<boolean> {
  const hook = readOutgoingSentHook(report.hook)
  const sent = hook ? await outgoingSentMessages(hook, deps.repoOfCwd) : []
  if (!hook || sent.length === 0) {
    return false
  }
  const sessionId = report.agentSessionId?.trim() || null
  const project = await deps.projectOf({ sessionId, cwd: hook.cwd }).catch(() => null)
  for (const message of sent) {
    deps.db().recordAgentSend({
      key: message.key,
      ts: message.ts,
      at: message.at ?? deps.now(),
      text: message.text,
      link: message.link,
      title: message.title,
      project,
      sessionId,
      call: { sessionId: hook.sessionId, toolUseId: hook.toolUseId }
    })
    // Custom build (hq-router graph, 26.11): our Slack message binds to the sending chat's task —
    // router v2 T1: to the work the owner confirmed on its Approve card, when it was held.
    const place = /^slack:([A-Z0-9]+):(\d+\.\d+)?$/.exec(message.key)
    if (place && sessionId && message.ts) {
      const router = deps.db().router
      router.bindSent({
        channel: place[1],
        ts: message.ts,
        threadTs: place[2] ?? null,
        sender: sessionId,
        at: message.at ?? deps.now(),
        work: router.approvedWork({ sessionId: hook.sessionId, toolUseId: hook.toolUseId })
      })
    }
    // Owner 09.12: a reply in someone's thread — the chat took that message (not a thread it began).
    const root = message.ts ? hqThreadRootOfReply(message.key, message.ts) : null
    if (root && sessionId && !deps.db().router.aiIsOwnSend(root.channel, root.ts)) {
      ;(deps.aiTakeReply ?? hqAiTakeReply)(root, sessionId)
    }
  }
  return true
}

/** The repo the folder's `origin` remote names, as glab would pick it. */
export function gitRepoOfCwd(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { timeout: 3_000 }, (error, out) =>
      resolve(error ? null : repoOfGitRemote(String(out)))
    )
  })
}
