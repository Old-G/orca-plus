// A held command may carry a client's data: it goes to no Claude account or gateway but the chat's own.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { ClaudeRun } from '../orca-plus/outgoing-approval/outgoing-claude-run'

const claude = vi.hoisted(() => ({
  env: {} as Record<string, string> | undefined,
  prompts: [] as string[]
}))

vi.mock('../agent-hooks/first-work/first-work-generation-target', () => ({
  resolveGenerationTarget: async () => ({ kind: 'local', env: claude.env })
}))
vi.mock('../text-generation/agent-generation-request', () => ({
  runGenerationRequest: async (input: { prompt: string }) => {
    claude.prompts.push(input.prompt)
    return { success: true, rawOutput: 'PASS' }
  }
}))

const { outgoingJudgeText } = await import('./outgoing-judge-text')

const CHAT = { home: '/Users/me', configDir: '/Users/me/work', ownAuth: true }
const SAME = { HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/work', PATH: '/bin' }

function ask(run: ClaudeRun = CHAT, command?: string) {
  const settings = {
    ...getDefaultSettings('/Users/me'),
    ...(command ? { agentCmdOverrides: { claude: command } } : {})
  }
  const runtime = { parts: { host: { accounts: { getCommitMessageAgentEnvironment: vi.fn() } } } }
  return Reflect.apply(outgoingJudgeText, null, [{ getSettings: () => settings }, runtime])(
    'q',
    run
  )
}

beforeEach(() => {
  claude.env = SAME
  claude.prompts = []
})

describe('the judge reads a command only on the login of its chat', () => {
  it('asks when the folder, the home and the endpoint are the same', async () => {
    expect(await ask()).toEqual({ ok: true, text: 'PASS' })
    claude.env = { HOME: '/Users/me' }
    expect(await ask({ ...CHAT, configDir: null })).toMatchObject({ ok: true })
  })

  it.each<[string, Record<string, string> | undefined]>([
    ['another account folder', { ...SAME, CLAUDE_CONFIG_DIR: '/Users/me/home' }],
    ['the default folder', { HOME: '/Users/me' }],
    ['another home, as in WSL', { ...SAME, HOME: '/home/me' }],
    ['a gateway', { ...SAME, ANTHROPIC_BASE_URL: 'https://gateway.example.com' }],
    ['a key', { ...SAME, ANTHROPIC_API_KEY: 'example' }],
    ['another provider', { ...SAME, CLAUDE_CODE_USE_BEDROCK: '1' }],
    ['an unknown environment', undefined]
  ])('sends nothing when the judge would run on %s', async (_name, env) => {
    claude.env = env
    expect(await ask()).toMatchObject({ ok: false })
    expect(claude.prompts).toEqual([])
  })

  it('sends nothing for a chat on a gateway, or through a command that may pick an account', async () => {
    expect(await ask({ ...CHAT, ownAuth: false })).toMatchObject({ ok: false })
    expect(await ask(CHAT, 'claude-work')).toMatchObject({ ok: false })
    expect(claude.prompts).toEqual([])
  })
})
