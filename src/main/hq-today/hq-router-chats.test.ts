import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HqSession } from '../../shared/hq-journal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterChats, hqRouterChatsNow, hqRouterRunsDir } from './hq-router-chats'

const NOW = 10_000_000_000

function session(sessionId: string, extra: Partial<HqSession> = {}): HqSession {
  return {
    sessionId,
    address: `acme/${sessionId}`,
    agent: 'claude',
    worktreeId: 'repo-acme::/Users/me/acme',
    workspace: 'personal',
    project: 'acme',
    state: 'done',
    contextPct: null,
    openedAt: NOW - 5_000,
    lastActivityAt: NOW - 1_000,
    closedAt: null,
    parentSessionId: null,
    taskRef: null,
    ...extra
  }
}

function runtime(sessions: HqSession[]): OrcaRuntimeService {
  return {
    pulseListJournal: () => [],
    pulseRouter: () => ({ roleOf: () => null, leadOf: () => null, liveChat: (id: string) => id }),
    pulseListRecentSessions: () => sessions,
    pulseLiveSessionOf: (id: string) => id,
    openedAgentSessionRecordStore: () => null
  } as unknown as OrcaRuntimeService
}

describe('router chats', () => {
  it('marks a chat without a tab closed, a mid-turn one open, an idle one done', () => {
    const chats = hqRouterChats(
      runtime([
        session('working', { state: 'working' }),
        session('idle'),
        session('no-tab', { state: 'working' }),
        session('gone', { state: 'closed' })
      ]),
      NOW,
      new Set(['working', 'idle'])
    )
    expect(chats.map((chat) => [chat.sessionId, chat.state])).toEqual([
      ['working', 'open'],
      ['idle', 'done'],
      ['no-tab', 'closed']
    ])
  })

  it('closes no chat when the tabs could not be read', () => {
    const chats = hqRouterChats(runtime([session('idle')]), NOW, null)
    expect(chats[0].state).toBe('done')
  })
})

describe('hqRouterChatsNow (ship review 09.12: the chats right before an anchor send)', () => {
  const name = '2026-12-01-lead-x.md'
  const plan = (status: string, lead = 'Lead chat: `acme/lead` (lead)') =>
    [
      '# LEAD · test',
      lead,
      '',
      '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check (pass/fail command) |',
      '|---|---|---|---|---|---|---|',
      `| T1 | first | acme | worker | ${status} | 4 | \`run: true\` |`
    ].join('\n')
  const hq = (text: string, files: Record<string, string> = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
    mkdirSync(join(root, 'runs'))
    writeFileSync(join(root, 'runs', name), text)
    for (const [file, content] of Object.entries(files)) {
      writeFileSync(join(root, 'runs', file), content)
    }
    return root
  }
  // Why the two times: a scan that began long ago reads every plan again; one that began after the files
  // were written keeps its own copy of them.
  type Scan = { texts: Map<string, string>; at: number; runs?: string | null }
  const scanOf = (texts: Record<string, string>, at = 0, runs?: string | null): Scan => ({
    texts: new Map(Object.entries(texts)),
    at,
    ...(runs === undefined ? {} : { runs })
  })
  /** hqRouterChatsNow with the scan's runs/ folder as the HQ folder has it now, unless the test sets it. */
  const chatsNow = (rt: OrcaRuntimeService, root: string, target: string, scan: Scan | null) =>
    hqRouterChatsNow(
      rt,
      TABS,
      root,
      target,
      scan && { ...scan, runs: scan.runs === undefined ? hqRouterRunsDir(root) : scan.runs }
    )
  const later = () => Date.now() + 60_000
  const withLocks = (sessions: HqSession[]) =>
    ({
      ...runtime(sessions),
      pulseChats: () => ({
        taskLocks: () => [{ plan: '2026-12-01-lead-x', row: 'T1', sessionId: 'worker' }]
      })
    }) as unknown as OrcaRuntimeService
  const TABS = new Set(['worker', 'lead'])
  const lead = [session('lead', { address: 'acme/lead' })]
  const find = (chats: ReturnType<typeof hqRouterChatsNow>, id: string) =>
    chats.find((chat) => chat.sessionId === id)

  it('keeps a worker unfinished while its row is open, and takes its state from now', () => {
    const worker = find(
      chatsNow(
        withLocks([session('worker', { state: 'working' })]),
        hq(plan('идёт')),
        'worker',
        scanOf({ [name]: plan('идёт') })
      ),
      'worker'
    )
    expect(worker?.finished).toBe(false)
    expect(worker?.state).toBe('open')
  })

  it('finishes a worker whose row went DONE after the scan read its file', () => {
    const chats = chatsNow(
      withLocks([session('worker')]),
      hq(plan('DONE: PR #1 влит')),
      'worker',
      scanOf({ [name]: plan('идёт') }, later())
    )
    expect(find(chats, 'worker')?.finished).toBe(true)
  })

  it('drops a Lead whose Lead line changed after the scan, with or without «was», not one whose prose changed', () => {
    const scan = scanOf({ [name]: plan('идёт') }, later())
    for (const line of [
      'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)',
      'Lead chat: `acme/lead-2` (lead2)'
    ]) {
      expect(
        find(chatsNow(withLocks(lead), hq(plan('идёт', line)), 'lead', scan), 'lead')
      ).toBeUndefined()
    }
    expect(
      find(chatsNow(withLocks(lead), hq(`${plan('идёт')}\nmore notes`), 'lead', scan), 'lead')
    ).toBeDefined()
  })

  it('drops a Lead that handed over one of its two plans after the scan (Codex r1 on #169)', () => {
    const other = '2026-12-02-lead-y.md'
    const root = hq(plan('идёт', 'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)'), {
      [other]: plan('идёт')
    })
    const scan = scanOf({ [name]: plan('идёт'), [other]: plan('идёт') }, later())
    expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeUndefined()
  })

  it('reads a plan new since the scan that names the target as a former Lead', () => {
    const root = hq(plan('идёт'), {
      'shtab.md': 'Lead chat: `acme/lead-2` (lead2) (was: `acme/lead`, 09.12)\n'
    })
    const scan = scanOf({ [name]: plan('идёт') }, later())
    expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeUndefined()
  })

  it('reads a plan written after the scan began that only now names the target', () => {
    const before = plan('идёт', 'Lead chat: `acme/other` (other)')
    const root = hq(plan('идёт', 'Lead chat: `acme/other` (other) (was: `acme/lead`, 09.12)'))
    expect(
      find(chatsNow(withLocks(lead), root, 'lead', scanOf({ [name]: before })), 'lead')
    ).toBeUndefined()
  })

  it('reads a plan replaced after the scan began even when its mtime was set back (Codex r2 on #169)', () => {
    const before = plan('идёт', 'Lead chat: `acme/other` (other)')
    const root = hq(plan('идёт', 'Lead chat: `acme/other` (other) (was: `acme/lead`, 09.12)'))
    utimesSync(join(root, 'runs', name), new Date(2020, 0, 1), new Date(2020, 0, 1))
    const scan = scanOf({ [name]: before }, Date.now() - 30_000)
    expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'reads a plan symlink retargeted after the scan at an older file (ship review 09.12 r4)',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
      mkdirSync(join(root, 'runs'))
      mkdirSync(join(root, 'archive'))
      writeFileSync(
        join(root, 'archive', 'older.md'),
        plan('идёт', 'Lead chat: `acme/other` (other) (was: `acme/lead`, 09.12)')
      )
      // Why the wait: the older file's ctime must fall before the scan, past the second of slack.
      await new Promise((done) => setTimeout(done, 1_100))
      const scan = scanOf({ [name]: plan('идёт', 'Lead chat: `acme/other` (other)') }, Date.now())
      symlinkSync(join(root, 'archive', 'older.md'), join(root, 'runs', name))
      expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeUndefined()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'reads a plan whose link further down the chain is retargeted after the scan (ship review 09.12 r5)',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
      mkdirSync(join(root, 'runs'))
      mkdirSync(join(root, 'archive'))
      writeFileSync(
        join(root, 'archive', 'current.md'),
        plan('идёт', 'Lead chat: `acme/other` (other)')
      )
      writeFileSync(
        join(root, 'archive', 'older.md'),
        plan('идёт', 'Lead chat: `acme/other` (other) (was: `acme/lead`, 09.12)')
      )
      symlinkSync(join(root, 'archive', 'current.md'), join(root, 'link.md'))
      symlinkSync(join(root, 'link.md'), join(root, 'runs', name))
      // Why the wait: every file and the plan's own link must be older than the scan, past the slack.
      await new Promise((done) => setTimeout(done, 1_100))
      const scan = scanOf({ [name]: plan('идёт', 'Lead chat: `acme/other` (other)') }, Date.now())
      rmSync(join(root, 'link.md'))
      symlinkSync(join(root, 'archive', 'older.md'), join(root, 'link.md'))
      expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeUndefined()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'throws when runs/ resolves to another folder than at the scan, not when the same link stays (Codex r1 on #170)',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
      for (const dir of ['plans-a', 'plans-b']) {
        mkdirSync(join(root, dir))
        writeFileSync(join(root, dir, name), plan('идёт'))
      }
      symlinkSync(join(root, 'plans-a'), join(root, 'runs'))
      const scan = scanOf({ [name]: plan('идёт') }, Date.now() - 100)
      expect(find(chatsNow(withLocks(lead), root, 'lead', scan), 'lead')).toBeDefined()
      const at = hqRouterRunsDir(root)
      rmSync(join(root, 'runs'))
      symlinkSync(join(root, 'plans-b'), join(root, 'runs'))
      expect(() =>
        chatsNow(withLocks(lead), root, 'lead', scanOf({ [name]: plan('идёт') }, 0, at))
      ).toThrow('another folder')
    }
  )

  it('takes an HQ folder without runs/ as no plans; a missing HQ folder throws', () => {
    const root = mkdtempSync(join(tmpdir(), 'hq-chats-now-'))
    expect(find(chatsNow(withLocks(lead), root, 'lead', scanOf({})), 'lead')).toBeDefined()
    expect(() => chatsNow(withLocks(lead), join(root, 'gone'), 'lead', scanOf({}))).toThrow(
      /ENOENT/
    )
  })

  it('throws on a plan that is not a regular file, and without the scan', () => {
    const root = hq(plan('идёт'))
    mkdirSync(join(root, 'runs', 'odd.md'))
    expect(() => chatsNow(withLocks(lead), root, 'lead', scanOf({ [name]: plan('идёт') }))).toThrow(
      'not a regular file'
    )
    expect(() => chatsNow(withLocks([]), hq(plan('идёт')), 'worker', null)).toThrow(
      'no plan scan to recheck against'
    )
  })
})
