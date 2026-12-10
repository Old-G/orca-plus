// Custom build (aux-transcripts)
import { mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isAuxTranscriptHead, sweepClaudeAuxTranscripts } from './claude-aux-transcript-sweep'

const owner = '{"type":"session-owner","sessionId":"s"}'

function queued(prompt: string): string {
  return [
    owner,
    JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: prompt }),
    JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: prompt }
    })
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
    await symlink(join(root, 'projects'), join(root, 'profile-projects'))

    const result = await sweepClaudeAuxTranscripts({
      roots: [join(root, 'projects'), join(root, 'profile-projects'), join(root, 'missing')],
      since: 0,
      now
    })

    expect(result).toMatchObject({ checked: 2, removed: 1 })
    expect((await readdir(join(root, 'projects', '-hq'))).sort()).toEqual([
      'a',
      'b.jsonl',
      'fresh.jsonl',
      'notes.txt'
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

    const result = await sweepClaudeAuxTranscripts({
      roots: [join(root, 'projects')],
      since: now - 24 * hour,
      now
    })

    expect(result).toMatchObject({ checked: 1, removed: 1 })
    expect(await readdir(join(root, 'projects', '-hq'))).toEqual(['old.jsonl'])
  })
})
