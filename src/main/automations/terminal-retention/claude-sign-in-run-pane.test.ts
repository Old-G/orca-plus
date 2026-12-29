import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { provideClaudeSignInFacts } from '../dispatch/claude-sign-in-facts'
import { createReleaseSignInPane } from './claude-sign-in-run-pane'
import type { ReadonlyAutomationRun } from '../../../shared/automations/history/automation-run'

const PANE = 'tab-1:pane'
const run = {
  id: 'run-1',
  workspaceId: 'wt-1',
  terminalSessionId: 'tab-1',
  terminalPaneKey: PANE,
  terminalPtyId: 'pty-1',
  signInRefusal: { accountId: 'dead', at: 1, transcriptPath: '/home/a/projects/p/s1.jsonl' }
} as unknown as ReadonlyAutomationRun

let held: string[] = []

function pane(over: {
  state?: string
  transcriptPath?: string
  ptyId?: string
  use?: 'used' | 'unused' | 'unknown'
  focused?: boolean
}) {
  const closeTerminal = vi.fn(async () => ({}))
  const release = createReleaseSignInPane({
    parts: {
      agents: {
        getAgentStatusRowsForPane: () => [
          {
            state: over.state ?? 'done',
            providerSession: {
              transcriptPath: over.transcriptPath ?? '/home/b/projects/p/s1.jsonl'
            }
          }
        ]
      },
      records: {
        getTerminalHandleForPaneKey: () => 'handle',
        getTerminalPtyIdForHandle: () => over.ptyId ?? 'pty-1'
      },
      ptyHost: { getPtyLivenessVerdict: () => null },
      views: { readTerminalClientUse: () => over.use ?? 'unused' },
      sessions: {
        getWorkspaceSessionForWorktree: () => ({
          unifiedTabs: { 'wt-1': [{ id: 'tab-1', ...(over.focused ? { lastFocusedAt: 5 } : {}) }] }
        })
      },
      tabClose: { closeTerminal }
    }
  } as unknown as Parameters<typeof createReleaseSignInPane>[0])
  return { release, closeTerminal }
}

describe('the pane of a run turned away at the sign-in', () => {
  beforeEach(() => {
    held = [PANE]
    provideClaudeSignInFacts({
      activeAccountId: () => null,
      lastAuthenticatedAt: () => null,
      activeAccountReadAt: () => null,
      heldPaneKeys: () => held
    })
  })
  afterEach(() => provideClaudeSignInFacts(null))

  it('is closed when the guard holds it and nobody used it, so it is not continued beside the new run', async () => {
    const { release, closeTerminal } = pane({})
    expect(await release(run)).toBe('clear')
    expect(closeTerminal).toHaveBeenCalledWith('handle')
  })

  it.each([
    ['the owner looked at the tab', { focused: true }],
    ['the owner typed in it', { use: 'used' as const }],
    ['its use is unknown', { use: 'unknown' as const }],
    ['another process lives in it', { ptyId: 'pty-2' }],
    ['its agent works', { state: 'working' }]
  ])('stays open and is waited for when %s', async (_name, over) => {
    const { release, closeTerminal } = pane(over)
    expect(await release(run)).toBe('wait')
    expect(closeTerminal).not.toHaveBeenCalled()
  })

  it('is never closed when the guard does not hold it, and gives up on another session in it', async () => {
    held = []
    const free = pane({ focused: true })
    expect(await free.release(run)).toBe('clear')
    const moved = pane({ transcriptPath: '/home/b/projects/p/s2.jsonl' })
    expect(await moved.release(run)).toBe('moved')
    expect(free.closeTerminal).not.toHaveBeenCalled()
    expect(moved.closeTerminal).not.toHaveBeenCalled()
  })
})
