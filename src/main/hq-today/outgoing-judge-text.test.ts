import { beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { outgoingJudgeText } from './outgoing-judge-text'
import { generateHqText } from './hq-task-questions'

vi.mock('./hq-task-questions', async (original) => ({
  ...(await original<object>()),
  generateHqText: vi.fn(async () => ({ ok: true, text: 'PASS' }))
}))

const HOME = join('/profiles', 'work')
const own = join(HOME, 'projects', 'p', '1.jsonl')

function judge(prepare: () => Promise<unknown>, own: Partial<GlobalSettings> = {}) {
  const resolvers = { prepareForClaudeLaunch: vi.fn(prepare) }
  const runtime = {
    parts: { host: { accounts: { getCommitMessageAgentEnvironment: () => resolvers } } }
  }
  const store = {
    getSettings: () => ({ ...getDefaultSettings('/home/me'), hqPath: '/hq', ...own })
  }
  return outgoingJudgeText(store as never, runtime as never)
}

beforeEach(() => vi.mocked(generateHqText).mockClear())

describe('the account that reads a held command', () => {
  it('reads a command of a chat on the same account, on that very account', async () => {
    const first = { configDir: HOME, envPatch: {} }
    const other = { configDir: '/profiles/home', envPatch: {} }
    const prepared = [first, other]
    const ask = judge(async () => prepared.shift())
    expect(await ask('q', own)).toEqual({ ok: true, text: 'PASS' })
    const { getAgentEnvResolvers } = vi.mocked(generateHqText).mock.calls[0][2]
    expect(await getAgentEnvResolvers()?.prepareForClaudeLaunch?.()).toBe(first)
  })

  it("sends nothing when Claude starts by the owner's own command, which may pick another account", async () => {
    const ask = judge(async () => ({ configDir: HOME, envPatch: {} }), {
      agentCmdOverrides: { claude: 'CLAUDE_CONFIG_DIR=/profiles/home claude' }
    })
    expect(await ask('q', own)).toMatchObject({ ok: false })
    expect(generateHqText).not.toHaveBeenCalled()
  })

  it.each([
    ['another account', join('/profiles', 'home', 'projects', 'p', '1.jsonl')],
    ['a folder whose name only starts the same', join(HOME, 'projects2', '1')],
    ['an unknown account', null]
  ])('sends nothing when the chat runs on %s', async (_what, transcript) => {
    const ask = judge(async () => ({ configDir: HOME, envPatch: {} }))
    expect(await ask('q', transcript)).toMatchObject({ ok: false })
    expect(generateHqText).not.toHaveBeenCalled()
  })
})
