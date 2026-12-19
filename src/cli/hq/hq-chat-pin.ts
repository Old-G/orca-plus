// Custom build (hq-chat-pin, owner 19.12): `orca chat pin` / `orca chat unpin`.
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'

type HqChatPinResult = { sessionId: string; address: string | null; pinned: boolean }

export function hqChatPinHandler(pinned: boolean): CommandHandler {
  return async ({ flags, client, json }) => {
    const result = await client.call<HqChatPinResult>('chat.pin', {
      callerSessionId: process.env.ORCA_AGENT_SESSION_ID || undefined,
      callerWorktreeId: process.env.ORCA_WORKTREE_ID || process.env.ORCA_WORKSPACE_ID || undefined,
      callerCwd: process.cwd(),
      target: getRequiredStringFlag(flags, 'target'),
      pinned
    })
    printResult(result, json, (r) => {
      const name = r.address ?? r.sessionId.slice(0, 8)
      return r.pinned
        ? `Pinned ${name}: cleanup never closes it, messages are not batched.`
        : `Unpinned ${name}: cleanup may close it again.`
    })
  }
}
