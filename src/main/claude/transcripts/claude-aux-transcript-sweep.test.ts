// Custom build (aux-transcripts)
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isAuxPrompt,
  isAuxTranscript,
  isAuxTranscriptHead,
  nextAuxSweepDelay,
  sweepClaudeAuxTranscripts
} from './claude-aux-transcript-sweep'

const owner = '{"type":"session-owner","sessionId":"s"}'

function queued(prompt: string, entrypoint = 'sdk-cli', ...more: string[]): string {
  return [
    owner,
    JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: prompt }),
    ...[prompt, ...more].map((text) =>
      JSON.stringify({ type: 'user', entrypoint, message: { role: 'user', content: text } })
    ),
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'ok' } })
  ].join('\n')
}

function userText(prompt: string): string {
  return JSON.stringify({
    type: 'user',
    entrypoint: 'orca',
    message: { role: 'user', content: [{ type: 'text', text: prompt }] }
  })
}

describe('isAuxTranscriptHead', () => {
  it('matches the first prompt of Orca+ throwaway runs', () => {
    expect(
      isAuxTranscriptHead(queued("Name this chat from the user's first request. Write…"))
    ).toBe(true)
    expect(isAuxTranscriptHead(queued('Ты пишешь ленту «что сделано» для руководителя'))).toBe(true)
    expect(
      isAuxTranscriptHead(userText('A conversation in a Slack thread may wait on the user.'))
    ).toBe(true)
  })

  it('keeps a person chat, even one quoting an Orca+ prompt later on', () => {
    expect(isAuxTranscriptHead(queued('Fix the build please'))).toBe(false)
    expect(
      isAuxTranscriptHead(
        [
          userText('Why does it say this?'),
          userText("Name this chat from the user's first request.")
        ].join('\n')
      )
    ).toBe(false)
    expect(isAuxTranscriptHead(queued("Look: Name this chat from the user's first request."))).toBe(
      false
    )
    expect(isAuxTranscriptHead(owner)).toBe(false)
  })
})

describe('isAuxTranscript', () => {
  const opening = 'A new conversation started in Slack DM; its first message is from Ann.'

  it('proves a one-prompt claude -p run', () => {
    expect(isAuxTranscript(queued(opening))).toBe(true)
    const toolResult = JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] }
    })
    expect(isAuxTranscript(`${queued(opening)}\n${toolResult}`)).toBe(true)
  })

  it('keeps a person chat that opened with the same words', () => {
    expect(isAuxTranscript(queued(opening, 'cli'))).toBe(false)
    expect(isAuxTranscript(queued(opening, 'orca'))).toBe(false)
    expect(isAuxTranscript(queued(opening, 'sdk-cli', 'and now fix the bug'))).toBe(false)
    expect(isAuxTranscript(`${queued(opening)}\n{broken`)).toBe(false)
    expect(isAuxTranscript(owner)).toBe(false)
  })
})

describe('isAuxPrompt', () => {
  it('needs the fixed words after a place-naming opening', () => {
    expect(
      isAuxPrompt('A new conversation started in Slack DM; its first message is from Ann.')
    ).toBe(true)
    expect(
      isAuxPrompt('A conversation in a Slack thread may wait on the user. Read the whole talk')
    ).toBe(true)
    expect(
      isAuxPrompt('A conversation in a Slack DM waits on the user. Say what kind of message it is')
    ).toBe(true)
    expect(isAuxPrompt('A new conversation started in our repo, summarise it')).toBe(false)
    expect(isAuxPrompt('A conversation in Slack\n; its first message is from Ann')).toBe(false)
  })

  it('knows the voice and ClickUp reply runs', () => {
    expect(isAuxPrompt('Оформи надиктованное как короткую заметку-идею (Markdown).\nx')).toBe(true)
    expect(
      isAuxPrompt('Ты пишешь ответ владельца на последний комментарий в его задаче ClickUp.\nx')
    ).toBe(true)
  })
})

describe('nextAuxSweepDelay', () => {
  const day = 24 * 60 * 60 * 1000
  it('waits a day after removals and backs off to a week when idle', () => {
    expect(nextAuxSweepDelay(day / 2, 0)).toBe(day)
    expect(nextAuxSweepDelay(day, 0)).toBe(2 * day)
    expect(nextAuxSweepDelay(4 * day, 0)).toBe(7 * day)
    expect(nextAuxSweepDelay(7 * day, 0)).toBe(7 * day)
    expect(nextAuxSweepDelay(7 * day, 3)).toBe(day)
  })
})

describe('sweepClaudeAuxTranscripts', () => {
  let root: string
  const now = Date.parse('2026-12-10T12:00:00Z')
  const hour = 60 * 60 * 1000

  async function transcript(
    project: string,
    name: string,
    text: string,
    ageMs: number
  ): Promise<void> {
    await mkdir(join(root, 'projects', project), { recursive: true })
    const path = join(root, 'projects', project, name)
    await writeFile(path, text)
    const at = new Date(now - ageMs)
    await utimes(path, at, at)
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'aux-sweep-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('removes old Orca+ run transcripts only, once per real folder', async () => {
    await transcript(
      '-hq',
      'a.jsonl',
      queued('How much reasoning effort does the coding agent need'),
      2 * hour
    )
    await transcript('-hq', 'b.jsonl', queued('Please fix the build'), 2 * hour)
    await transcript(
      '-hq',
      'fresh.jsonl',
      queued('How much reasoning effort does the coding agent need'),
      60_000
    )
    await transcript(
      '-hq',
      'notes.txt',
      queued('How much reasoning effort does the coding agent need'),
      2 * hour
    )
    await mkdir(join(root, 'projects', '-hq', 'a', 'subagents'), { recursive: true })
    await writeFile(
      join(root, 'projects', '-hq', 'a', 'subagents', 'x.jsonl'),
      queued('How much reasoning effort does the coding agent need')
    )
    await transcript(
      '-hq',
      'person.jsonl',
      queued('A new conversation started in Slack DM; its first message is from Ann.', 'cli'),
      2 * hour
    )
    await transcript(
      '-hq',
      'two.jsonl',
      queued(
        'A new conversation started in Slack DM; its first message is from Ann.',
        'sdk-cli',
        'go on'
      ),
      2 * hour
    )
    await symlink(
      join(root, 'projects'),
      join(root, 'profile-projects'),
      process.platform === 'win32' ? 'junction' : undefined
    )

    const result = await sweepClaudeAuxTranscripts({
      roots: [join(root, 'projects'), join(root, 'profile-projects'), join(root, 'missing')],
      since: {},
      now
    })

    expect(result).toMatchObject({ checked: 4, removed: 1 })
    expect(Object.values(result.checkedThrough)).toEqual([now - hour])
    expect((await readdir(join(root, 'projects', '-hq'))).sort()).toEqual([
      'a',
      'b.jsonl',
      'fresh.jsonl',
      'notes.txt',
      'person.jsonl',
      'two.jsonl'
    ])
  })

  it('skips files already judged by an earlier pass', async () => {
    await transcript(
      '-hq',
      'old.jsonl',
      queued('Which GitLab repository holds the code of this project?'),
      30 * hour
    )
    await transcript(
      '-hq',
      'new.jsonl',
      queued('Which GitLab repository holds the code of this project?'),
      2 * hour
    )

    const real = await realpath(join(root, 'projects'))
    const result = await sweepClaudeAuxTranscripts({
      roots: [join(root, 'projects')],
      since: { [real]: now - 24 * hour },
      now
    })

    expect(result).toMatchObject({ checked: 1, removed: 1 })
    expect(await readdir(join(root, 'projects', '-hq'))).toEqual(['old.jsonl'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the mark of a root it could not read in full',
    async () => {
      await transcript('-a', 'x.jsonl', queued('Please fix the build'), 2 * hour)
      await transcript('-b', 'y.jsonl', queued('Please fix the build'), 2 * hour)
      await chmod(join(root, 'projects', '-b'), 0o000)
      try {
        const real = await realpath(join(root, 'projects'))
        const result = await sweepClaudeAuxTranscripts({
          roots: [join(root, 'projects')],
          since: { [real]: 5 },
          now
        })
        expect(result.checked).toBe(1)
        expect(result.checkedThrough).toEqual({})
      } finally {
        await chmod(join(root, 'projects', '-b'), 0o755)
      }
    }
  )
})
