import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AGENT_CONVERSATION_HANDLERS } from './agent-conversations'

afterEach(() => {
  vi.restoreAllMocks()
})

it('does not split an emoji at the 200-code-unit last-reply cut', async () => {
  const a199 = 'a'.repeat(199)
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_agents',
    ok: true,
    result: {
      agents: [
        {
          orcaSessionId: 's1',
          kind: 'terminal',
          agent: 'codex',
          state: 'done',
          worktreeId: 'wt1',
          workspace: 'feature',
          paneKey: 'p1',
          title: null,
          lastAssistantMessage: `${a199}😀tail`,
          updatedAt: 0
        }
      ],
      truncated: false,
      hostScope: { omittedHostIds: [] }
    },
    _meta: { runtimeId: 'rt_test' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_CONVERSATION_HANDLERS['agent list']!({
    flags: new Map(),
    client,
    cwd: '/',
    json: false
  })

  expect(String(log.mock.calls[0]?.[0]).split('\n').at(-1)).toBe(`  last reply: ${a199}`)
})

// Custom build (agent-focus): `orca agent focus`.
describe('agent focus', () => {
  const ID = '11111111-2222-3333-4444-555555555555'

  async function run(result: unknown, json: boolean) {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_focus',
      ok: true,
      result,
      _meta: { runtimeId: 'rt_test' }
    } as never)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await AGENT_CONVERSATION_HANDLERS['agent focus']!({
      flags: new Map([['id', `orca_session_id:${ID}`]]),
      client,
      cwd: '/',
      json
    })
    return { call, log }
  }

  const shown = {
    orcaSessionId: ID,
    worktreeId: 'wt-acme',
    workspace: 'Acme main',
    tabId: 'tab-1',
    where: 'workspace',
    reopened: true,
    confirmed: true
  }

  it('sends the ID and prints where the chat was shown', async () => {
    const { call, log } = await run(shown, false)
    expect(call).toHaveBeenCalledWith('agent.focus', { id: `orca_session_id:${ID}` })
    expect(String(log.mock.calls[0]?.[0])).toBe(
      'Shown on screen in workspace Acme main (tab tab-1).\nBrought back from History.'
    )
  })

  it('prints the whole object with --json', async () => {
    const { log } = await run(shown, true)
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      result: { reopened: true, confirmed: true, tabId: 'tab-1' }
    })
  })

  it('is a known command with its spec', async () => {
    const { AGENT_CONVERSATION_COMMAND_SPECS } = await import('../specs/agent-conversations')
    const spec = AGENT_CONVERSATION_COMMAND_SPECS.find((s) => s.path.join(' ') === 'agent focus')
    expect(spec?.positionalArgs).toEqual(['id'])
    expect(spec?.summary).toBe('Show a chat on screen in Orca, by its Orca session ID')
  })
})
