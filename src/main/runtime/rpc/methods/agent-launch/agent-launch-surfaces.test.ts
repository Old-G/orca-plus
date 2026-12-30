// Custom build (auto-effort)
import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../core'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../callers/rpc-caller-identity'
import { openedByOwner } from '../../../../orca-plus/work-slots/owner-openings'
import { isLaunchBrief } from '../../../../native-chat/auto-effort/launch-briefs'

describe('agentLaunchSurfaceFactory launch briefs', () => {
  it('marks an opening message as a brief unless a person’s window opened the chat', async () => {
    const runtime = { requireStore: () => ({ getSettings: () => ({}) }) }
    const opens = async (caller: RpcContext['caller'], sessionId: string) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the brief is marked before the launch reads anything else.
      const surfaces = agentLaunchSurfaceFactory({ runtime, caller } as unknown as RpcContext)
      const blocks = [{ type: 'text' as const, text: 'Rebuild the export' }]
      const body = { kind: 'message' as const, role: 'user' as const, blocks }
      await surfaces
        .createStructuredSession({
          worktreeId: 'repo::wt',
          agent: 'claude',
          sessionId,
          options: {},
          firstMessage: { clientMessageId: `m-${sessionId}`, body }
        })
        .catch(() => undefined)
      return isLaunchBrief(sessionId, 'Rebuild the export')
    }
    expect(await opens(LOCAL_CLI_RPC_CALLER, 'from-the-cli')).toBe(true)
    expect(await opens(undefined, 'from-the-app')).toBe(true)
    expect(await opens(DESKTOP_RPC_CALLER, 'from-the-window')).toBe(false)
    expect(openedByOwner('from-the-window')).toBe(true)
    expect(openedByOwner('from-the-cli')).toBe(false)
  })
})
