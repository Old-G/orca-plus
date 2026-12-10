// Custom build (google-disconnect-forget)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { planCommitMessageGeneration } from '../../shared/source-control/ai/generation/commit-message-plan'

const runs = vi.hoisted(() => ({
  args: [] as (string | undefined)[],
  answers: [] as { success: boolean; [key: string]: unknown }[]
}))

vi.mock('../agent-hooks/first-work/first-work-generation-target', () => ({
  resolveGenerationTarget: async () => ({ kind: 'local' })
}))
vi.mock('../text-generation/agent-generation-request', () => ({
  runGenerationRequest: async (input: { params: { agentArgs?: string } }) => {
    runs.args.push(input.params.agentArgs)
    return runs.answers.shift() ?? { success: true, rawOutput: 'ok' }
  }
}))

const { generateHqText } = await import('./hq-task-questions')
const { HQ_LEDGER_PROMISES_TEXT } = await import('./hq-ledger-promises')

const deps = {
  settings: getDefaultSettings('/Users/me'),
  cwd: '/Users/me/hq',
  getAgentEnvResolvers: () => undefined
}

beforeEach(() => {
  runs.args = []
  runs.answers = []
})

describe('an HQ run leaves no transcript', () => {
  it('passes --no-session-persistence on every run, once', async () => {
    await generateHqText('q', { emptyResultName: 'guess', operation: 'hq-ledger-guess' }, deps)
    await generateHqText('q', { emptyResultName: 'posts', operation: 'hq-feed-posts' }, deps)
    for (const args of runs.args) {
      expect(args?.split(/\s+/).filter((a) => a === '--no-session-persistence')).toHaveLength(1)
    }

    const planned = planCommitMessageGeneration(
      { agentId: 'claude', model: 'haiku', agentArgs: runs.args[0] },
      'q'
    )
    if (!planned.ok) {
      throw new Error(planned.error)
    }
    expect(planned.plan.args).toContain('--no-session-persistence')
  })

  it('keeps it on a lean run and on the full retry after a lean refusal', async () => {
    runs.answers = [
      {
        success: false,
        error: 'refused',
        failureOutput: { exitCode: 1, stderr: "error: unknown option '--no-chrome'", stdout: '' }
      }
    ]
    const result = await generateHqText(
      'q',
      { emptyResultName: 'gist', operation: 'hq-slack-intake' },
      deps
    )
    expect(result).toEqual({ ok: true, text: 'ok' })
    expect(runs.args).toHaveLength(2)
    expect(runs.args[0]).toContain('--no-chrome')
    expect(runs.args.every((args) => args?.includes('--no-session-persistence'))).toBe(true)
  })

  it('runs once without the flag on a CLI that refuses it, but never for a letter', async () => {
    const refused = {
      success: false,
      error: 'refused',
      failureOutput: {
        exitCode: 1,
        stderr: "error: unknown option '--no-session-persistence'",
        stdout: ''
      }
    }
    runs.answers = [refused]
    const posts = await generateHqText(
      'q',
      { emptyResultName: 'posts', operation: 'hq-feed-posts' },
      deps
    )
    expect(posts).toEqual({ ok: true, text: 'ok' })
    expect(runs.args.map((args) => args?.includes('--no-session-persistence'))).toEqual([
      true,
      false
    ])

    runs.args = []
    runs.answers = [refused]
    const letter = await generateHqText(
      'q',
      { emptyResultName: 'guess', operation: 'hq-ledger-guess', noTranscript: true },
      deps
    )
    expect(letter).toEqual({ ok: false, error: 'refused' })
    expect(runs.args).toHaveLength(1)
  })

  it('never runs the promises finder without the flag: its lines carry Gmail letters', async () => {
    const refused = {
      success: false,
      error: 'refused',
      failureOutput: {
        exitCode: 1,
        stderr: "error: unknown option '--no-session-persistence'",
        stdout: ''
      }
    }
    runs.answers = [refused, refused, refused]
    const result = await generateHqText('q', { ...HQ_LEDGER_PROMISES_TEXT, model: 'sonnet' }, deps)
    expect(result).toEqual({ ok: false, error: 'refused' })
    expect(runs.args.length).toBeGreaterThan(0)
    expect(runs.args.every((args) => args?.includes('--no-session-persistence'))).toBe(true)
  })
})
