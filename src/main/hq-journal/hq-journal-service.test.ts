import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HQ_OWNER_WORDS_SOURCE, HQ_OWNER_WORDS_UNDELIVERED_SOURCE } from '../../shared/hq-journal'
import { agentFinishedBellItem } from '../../shared/pulse-bell'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { readOutgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'
import { HQ_PERMISSION_RESEND_SOURCE } from '../../shared/pulse-permission'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { OutgoingApprovalGate } from '../orca-plus/outgoing-approval/outgoing-approval-gate'
import {
  HQ_BELL_FULL_MS,
  HQ_BELL_MARK_SLACK_MS,
  HQ_FINISHED_MARK_SLACK_MS,
  HQ_JOURNAL_PART,
  HQ_JOURNAL_SYNC_WINDOW_MS
} from './hq-journal-collect'
import { hqPhoneUnsentRows } from './hq-phone-send'
import { permissionJournal } from './hq-journal-permission'
import { createHqJournalService, type HqJournalService } from './hq-journal-service'

let hq: string
let db: PulseDb
let service: HqJournalService
let clock: number
let journalOn: boolean
let bellReads: (number | undefined)[]
let finishedReads: number[]
let duringFinishedRead: (() => void) | null
let dbNow: () => number
let failRecord: boolean

const API_WORKTREE = 'r-api::/Users/me/wt/api'
const KITE_WORKTREE = 'r-kite::/Users/me/Projects/kite'

function reportName(at: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `codex-review-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}-${pad(at.getMinutes())}.md`
}

async function writeHq(): Promise<void> {
  const file = async (path: string, text: string): Promise<void> => {
    await mkdir(join(hq, path, '..'), { recursive: true })
    await writeFile(join(hq, path), text)
  }
  await file(
    'workspaces/acme/workspace.yaml',
    'name: Acme\ncolor: "#3b82f6"\norder: 1\nprojects: [acme-api]\nmessenger: slack\ntasks: clickup\n'
  )
  await file(
    'workspaces/hobby/workspace.yaml',
    'name: Hobby\ncolor: "#a855f7"\norder: 2\nprojects: [kite]\nmcp:\n  deny: [claude.ai Acme*, acme_crm]\n'
  )
  await file('projects/acme-api.md', '---\nid: r-api\nproject: acme-api\n---\n# Acme API\n')
  await file('projects/kite.md', '---\nid: r-kite\nproject: kite\n---\n# Kite\n')
  await file(
    `updates/${reportName(new Date(Date.now() - 60 * 60_000))}`,
    [
      '# Codex за день',
      '',
      '## acme-api · коммитов: 2',
      '',
      '- **[P1] Retry the refund call once** — `src/refunds.ts:10-12`',
      '  A timeout leaves the refund half done.',
      '',
      '## kite · коммитов: 1',
      '',
      '- **[P3] Name the kite colour constant** — `src/kite.ts:3`',
      '  Magic number.',
      ''
    ].join('\n')
  )
}

function seedPulse(): void {
  const ann = db.upsertPerson({ name: 'Ann' })
  const asked = db.addWaiting({
    direction: 'on-them',
    title: 'Refund limits for March',
    personId: ann.id,
    project: 'acme-api',
    source: 'slack',
    agentSessionId: 'claude_api',
    worktreeId: API_WORKTREE
  })
  db.recordWaitingReply(asked.id, {
    text: 'Up to 200 per order',
    author: 'Ann',
    ts: '1.5',
    link: 'https://acme.slack.com/archives/C1/p15'
  })
  const task = db.addWaiting({
    direction: 'on-them',
    title: 'Review the API spec',
    personId: ann.id,
    project: 'acme-api',
    source: 'clickup'
  })
  db.recordWaitingReply(task.id, {
    text: 'Looks fine, merge it',
    author: 'Ann',
    ts: '2.0',
    link: 'https://app.clickup.com/t/abc?comment=9'
  })
  db.closeWaiting(task.id, 'resolved', 'merged')
  const draft = db.addDraft({
    kind: 'message',
    body: 'Thanks, Ann — merging today.',
    target: '#acme-dev',
    source: 'gate',
    call: {
      agent: 'claude',
      toolName: 'mcp__slack__send_message',
      toolInput: { text: 'Thanks' },
      toolUseId: null,
      sessionId: null,
      cwd: '/Users/me/wt/api',
      paneKey: null,
      agentSessionId: 'claude_api',
      service: 'Slack',
      operation: 'send',
      editField: null
    }
  }).record
  db.decideDraft(draft.id, 'approved')
  db.addInboxItem(
    agentFinishedBellItem({
      paneKey: chatPaneKey('claude_kite'),
      worktreeId: KITE_WORKTREE,
      agentLabel: 'Claude',
      place: 'kite / main',
      sessionTitle: 'Kite colours',
      lastMessage: 'Moved the kite palette into one file and added the missing dark shade.'
    })
  )
}

/** `orca hq report` for the chat's turn. */
function reportTurn(sessionId: string, at: number): void {
  db.recordJournal([
    {
      workspace: 'acme',
      kind: 'chat.report',
      at,
      project: 'acme-api',
      address: null,
      sessionId,
      personId: null,
      title: 'Export split in two',
      needs: 'nobody',
      status: 'done',
      replyTo: null,
      refKind: 'session',
      refId: sessionId,
      source: 'chat-report',
      dedupeKey: `chat-report:${sessionId}:${at}`
    }
  ])
}

/** The bell card of a finished turn; closed, as the next turn leaves it. */
function finishTurn(sessionId: string, lastMessage: string): string {
  const { id } = db.addInboxItem(
    agentFinishedBellItem({
      paneKey: chatPaneKey(sessionId),
      worktreeId: API_WORKTREE,
      agentLabel: 'Claude',
      place: 'api / main',
      sessionTitle: sessionId,
      lastMessage
    })
  ).record
  db.markInboxDone(id, 'replaced')
  return id
}

beforeEach(async () => {
  hq = await mkdtemp(join(tmpdir(), 'orca-hq-journal-'))
  await writeHq()
  dbNow = Date.now
  db = new PulseDb(':memory:', { now: () => dbNow() })
  seedPulse()
  clock = Date.now()
  journalOn = true
  bellReads = []
  finishedReads = []
  duringFinishedRead = null
  failRecord = false
  service = createHqJournalService({
    enabled: () => journalOn,
    hqPath: () => hq,
    repos: () => [
      { id: 'r-api', path: '/Users/me/Projects/acme-api', displayName: 'Acme API' },
      { id: 'r-kite', path: '/Users/me/Projects/kite', displayName: 'Kite' },
      { id: 'r-hq', path: hq, displayName: 'HQ' }
    ],
    folderGroup: () => null,
    sessionWorkspace: (id) =>
      ({ claude_api: API_WORKTREE, claude_kite: KITE_WORKTREE, claude_hq: `r-hq::${hq}` })[id] ??
      null,
    pulse: {
      listWaitings: () => db.listWaitings(),
      listDrafts: (ids, updatedSince) => db.listDraftsTouching(ids, updatedSince),
      listDecisions: (limit) => db.listDecisions({ limit }),
      listFinishedChats: (since) => {
        finishedReads.push(since)
        duringFinishedRead?.()
        return db.listInbox({ includeDone: true, kind: 'agent-finished', since })
      },
      listBell: (since, doneSince) => {
        bellReads.push(doneSince)
        return db.listInbox({ includeDone: true, since, pressed: true, doneSince })
      },
      listPeople: () => db.listPeople(),
      record: (inputs) => {
        if (failRecord) {
          throw new Error('disk full')
        }
        return db.recordJournal(inputs)
      },
      noteSessions: (inputs) => db.noteSessions(inputs),
      getSession: (id) => db.getSession(id),
      list: (query) => db.listJournal(query)
    },
    now: () => clock,
    log: () => {}
  })
})

afterEach(async () => {
  service.dispose()
  db.close()
  await rm(hq, { recursive: true, force: true })
})

describe('HQ+ journal', () => {
  it('turns every source into journal rows once, and HQ+ sees their headings', async () => {
    const first = await service.sync()
    expect(first.added).toBeGreaterThan(0)
    expect(await service.sync()).toEqual({ added: 0, settled: 0, moved: 0 })

    const overview = await service.events({ sessionId: 'claude_hq' })
    if (overview.scope !== 'overview') {
      throw new Error('expected the overview')
    }
    const kinds = overview.headers.map((entry) => `${entry.workspace} ${entry.kind}`)
    expect(kinds).toEqual(
      expect.arrayContaining([
        'acme waiting.open',
        'acme waiting.done',
        'acme person.reply',
        'acme approve.request',
        'acme approve.result',
        'acme review.finding',
        'hobby chat.report',
        'hobby review.finding'
      ])
    )
    expect(overview.headers.some((entry) => Reflect.has(entry, 'body'))).toBe(false)
    const replies = db.listJournal({ kind: 'person.reply' })
    // Why: both answers carry the same moment; their order between them means nothing.
    expect(
      replies
        .map((entry) => [entry.source, entry.needs, entry.status])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    ).toEqual([
      ['clickup-poller', 'owner:decide', 'done'],
      ['slack-reader', 'agent:claude_api', 'open']
    ])
    expect(db.getSession('claude_kite')).toMatchObject({ workspace: 'hobby', project: 'kite' })
    const agentsMove = await service.events({ sessionId: 'claude_hq', needs: 'agent' })
    expect(
      agentsMove.scope === 'overview' && agentsMove.headers.map((entry) => entry.kind)
    ).toEqual(['person.reply', 'review.finding'])
  })

  it("logs the owner's own choices for the trust ladder, and not cards that closed by themselves", async () => {
    const skipped = db.addInboxItem({ kind: 'hq-intake', title: 'Ann: look at the export' })
    db.markInboxDone(skipped.record.id, 'skipped')
    const gone = db.addInboxItem({ kind: 'slack-request', title: 'Bob: synced away' })
    db.markInboxDone(gone.record.id, 'gone')
    await service.sync()
    const sources = db.listJournal({ kind: 'owner.decision' }).map((entry) => entry.source)
    expect(sources).toContain('owner:bell:hq-intake:rejected')
    expect(sources.some((source) => source?.startsWith('owner:bell:slack-request'))).toBe(false)
    expect(
      sources.some((source) => /^owner:[a-z-]+:(accepted|edited|rejected)$/.test(source ?? ''))
    ).toBe(true)
  })

  it('reads the whole bell window once, then only the cards closed since the last recorded pass', async () => {
    const early = db.addInboxItem({ kind: 'hq-intake', title: 'Ann: look at the export' })
    db.markInboxDone(early.record.id, 'skipped')
    const first = clock
    await service.sync()
    expect(bellReads).toEqual([undefined])

    const late = db.addInboxItem({ kind: 'hq-intake', title: 'Bob: rename the report' })
    db.markInboxDone(late.record.id, 'skipped')
    clock = first + 60_000
    await service.sync()
    expect(bellReads).toEqual([undefined, first - HQ_BELL_MARK_SLACK_MS])
    const decided = db.listJournal({ kind: 'owner.decision' }).map((entry) => entry.refId)
    expect(decided.filter((ref) => ref === early.record.id)).toHaveLength(1)
    expect(decided.filter((ref) => ref === late.record.id)).toHaveLength(1)
  })

  it('keeps the bell mark where it was when recording a pass fails', async () => {
    await service.sync()
    const first = clock
    failRecord = true
    clock = first + 60_000
    const lost = db.addInboxItem({ kind: 'hq-intake', title: 'Cy: check the invoice' })
    db.markInboxDone(lost.record.id, 'skipped')
    await service.sync()
    failRecord = false
    clock = first + 120_000
    await service.sync()
    expect(bellReads).toEqual([
      undefined,
      first - HQ_BELL_MARK_SLACK_MS,
      first - HQ_BELL_MARK_SLACK_MS
    ])
    const decided = db.listJournal({ kind: 'owner.decision' }).map((entry) => entry.refId)
    expect(decided.filter((ref) => ref === lost.record.id)).toHaveLength(1)
  })

  it('reads the whole bell window again after an hour', async () => {
    await service.sync()
    clock += HQ_BELL_FULL_MS
    await service.sync()
    expect(bellReads).toEqual([undefined, undefined])
  })

  it('the journal reads only newly closed chats', async () => {
    dbNow = () => clock
    const start = clock
    const minute = 60_000
    // Each chat reported its earlier turn itself: one well before the slack, one inside it.
    const chats = { claude_early: start - 180 * minute, claude_recent: start - 30 * minute }
    for (const [sessionId, at] of Object.entries(chats)) {
      reportTurn(sessionId, at - minute)
      clock = at
      finishTurn(sessionId, 'Split the export into two files and moved the shared header out.')
    }
    clock = start
    await service.sync()
    clock = start + 50 * minute
    await service.sync()

    // The next turn has no report of its own, so its finish is the only record of it.
    clock = start + 55 * minute
    const next = Object.keys(chats).map((sessionId) =>
      finishTurn(sessionId, 'Added the missing totals row and checked the sums.')
    )
    await service.sync()

    expect(finishedReads).toEqual([
      start - HQ_JOURNAL_SYNC_WINDOW_MS,
      start - HQ_FINISHED_MARK_SLACK_MS,
      start + 50 * minute - HQ_FINISHED_MARK_SLACK_MS
    ])
    const rows = db
      .listJournal({ kind: 'chat.report' })
      .filter((entry) => entry.source === 'chat-finished' && (entry.sessionId ?? '') in chats)
    expect(rows.map((entry) => entry.refId).sort()).toEqual(next.sort())
  })

  it('adds no second row for a turn reported while its finish is being read', async () => {
    duringFinishedRead = () => {
      reportTurn('claude_late', Date.now())
      finishTurn('claude_late', 'Split the export into two files and moved the shared header out.')
    }
    await service.sync()
    expect(
      db
        .listJournal({ kind: 'chat.report' })
        .filter((entry) => entry.sessionId === 'claude_late')
        .map((entry) => entry.source)
    ).toEqual(['chat-report'])
  })

  it('records every row of a pass longer than one part', async () => {
    for (let turn = 0; turn <= HQ_JOURNAL_PART; turn += 1) {
      finishTurn(`claude_${turn}`, 'Split the export into two files and moved the header out.')
    }
    await service.sync()
    // One more than the loop: the seeded chat finished a turn too.
    expect(db.countJournalBySource('chat.report', 0)).toEqual([
      { source: 'chat-finished', count: HQ_JOURNAL_PART + 2 }
    ])
  })

  it('reads two weeks of finished chats again when a project changes its room', async () => {
    await service.sync()
    const roomOf = () =>
      db.listJournal({ kind: 'chat.report' }).find((entry) => entry.sessionId === 'claude_kite')
        ?.workspace
    expect(roomOf()).toBe('hobby')
    await writeFile(join(hq, 'workspaces/hobby/workspace.yaml'), 'name: Hobby\norder: 2\n')
    await writeFile(
      join(hq, 'workspaces/acme/workspace.yaml'),
      'name: Acme\norder: 1\nprojects: [acme-api, kite]\n'
    )
    clock += 2 * 60_000
    await service.sync()
    expect(finishedReads.at(-1)).toBe(clock - HQ_JOURNAL_SYNC_WINDOW_MS)
    expect(roomOf()).toBe('acme')
  })

  it("never shows a chat another room's entries", async () => {
    await service.sync()
    const kite = await service.events({ sessionId: 'claude_kite', cwd: hq })
    if (kite.scope !== 'room') {
      throw new Error('expected a room')
    }
    expect(kite.room).toBe('hobby')
    expect(kite.entries.length).toBeGreaterThan(0)
    expect(kite.entries.every((entry) => entry.workspace === 'hobby')).toBe(true)
    expect(JSON.stringify(kite.entries)).not.toMatch(/Ann|acme|refund/i)
    await expect(service.events({ sessionId: 'claude_kite', room: 'acme' })).rejects.toThrow(
      /only HQ\+/
    )
  })

  it('no reader of events gets words taken back from a phone, whatever it filters by', async () => {
    const words = 'Refund everyone from the phone'
    const to = {
      workspace: 'acme',
      project: 'acme-api',
      address: 'acme-api/payouts',
      sessionId: 'claude_api'
    }
    const sent = (id: string, title: string) => ({
      ...to,
      kind: 'chat.message',
      at: clock,
      personId: null,
      title: `From HQ+: ${title}`,
      body: title,
      needs: 'nobody' as const,
      status: 'done' as const,
      replyTo: null,
      refKind: null,
      refId: null,
      source: 'chat-send',
      dedupeKey: `owner-send:${id}`
    })
    db.recordJournal([sent('op-1', 'Kept words'), sent('op-10', words)])
    db.recordJournal(hqPhoneUnsentRows(to, words, null, null, 'op-10:look', clock))
    for (const caller of [{ sessionId: 'claude_api' }, { sessionId: 'claude_hq', room: 'acme' }]) {
      for (const filter of [{}, { kind: 'chat.message' }, { limit: 1, kind: 'chat.message' }]) {
        const seen = JSON.stringify(await service.events({ ...caller, ...filter }))
        expect(seen).not.toContain(words)
        expect(seen).toContain('Kept words')
      }
    }
    expect(JSON.stringify(await service.events({ sessionId: 'claude_hq' }))).not.toContain(words)
  })

  it.each([
    ['lets it through', true, 0],
    ['leaves it to the owner', false, 1]
  ])(
    'a held command a model reads is no question in the feed; then the model %s',
    async (_what, pass, asked) => {
      let answer = (_verdict: { pass: boolean; why: string }): void => {}
      const gate = new OutgoingApprovalGate({
        db: () => db,
        judge: () => new Promise((resolve) => (answer = resolve))
      })
      const command = "ssh host-a 'rm -rf ~/t1-eval'"
      const held = gate.submit({
        hook: {
          session_id: 's1',
          cwd: '/Users/me/wt/api',
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
          tool_use_id: 'toolu_1'
        },
        agent: 'claude',
        paneKey: null,
        agentSessionId: 'claude_api'
      })
      const questions = () =>
        db
          .listJournal({ kind: 'approve.request' })
          .filter(({ body, status }) => body === command && status === 'open')
      await service.sync()
      expect(questions()).toEqual([])
      answer({ pass, why: 'read' })
      await gate.wait(held.state === 'pending' ? held.id : '')
      await service.sync()
      expect(questions()).toHaveLength(asked)
    }
  )

  it('no reader of events gets the note of an answer a phone could not deliver; the retry card keeps it', async () => {
    const note = 'Only after the payroll run'
    const { record: draft } = db.addDraft({
      kind: 'other',
      title: 'Deploy payouts',
      body: 'Run the deploy',
      target: 'claude_api',
      source: 'permission'
    })
    const decision = db.logDecision({ title: 'Deploy payouts', source: 'owner' })
    const place = () => ({ room: 'acme', project: 'acme-api', hq: false, firm: true })
    const sync = (permissionDelivery: 'pending' | 'failed', permissionFailures: number) =>
      db.recordJournal(
        permissionJournal(draft, place, {
          ...decision,
          outcome: 'approved',
          draftId: draft.id,
          sentContext: readOutgoingSentContext({
            agentSessionId: 'claude_api',
            permissionDelivery,
            permissionFailures,
            permissionNote: note,
            permissionStopped: 'phone'
          })
        }).map((row) => ({ ...row, address: 'acme-api/payouts' }))
      )
    const ownerWords = (source: string, status: 'open' | 'dropped' | 'done', body: string) => ({
      workspace: 'acme',
      project: 'acme-api',
      address: 'acme-api/payouts',
      sessionId: 'claude_api',
      kind: 'chat.message',
      at: clock,
      personId: null,
      title: `Words: ${body}`,
      body,
      needs: 'nobody' as const,
      status,
      replyTo: null,
      refKind: null,
      refId: null,
      source,
      dedupeKey: `${source}:${status}`
    })
    db.recordJournal([
      ownerWords(HQ_OWNER_WORDS_SOURCE, 'open', note),
      ownerWords(HQ_OWNER_WORDS_SOURCE, 'dropped', note),
      ownerWords(HQ_OWNER_WORDS_UNDELIVERED_SOURCE, 'open', note),
      ownerWords(HQ_OWNER_WORDS_SOURCE, 'done', 'Words the chat has')
    ])
    const filters = [{}, { needs: 'owner' }, { kind: 'approve.*' }, { text: 'payroll' }]
    // The card is sent again and comes back again; its row keeps the note under another source each time.
    for (const [delivery, failures] of [
      ['failed', 1],
      ['pending', 1],
      ['failed', 2]
    ] as const) {
      sync(delivery, failures)
      for (const caller of [
        { sessionId: 'claude_api' },
        { sessionId: 'claude_hq', room: 'acme' },
        { sessionId: 'claude_hq' }
      ]) {
        for (const filter of filters) {
          expect(JSON.stringify(await service.events({ ...caller, ...filter }))).not.toContain(note)
        }
      }
    }
    expect(JSON.stringify(await service.events({ sessionId: 'claude_api' }))).toContain(
      'Words the chat has'
    )
    expect(JSON.stringify(await service.events({ sessionId: 'claude_api' }))).toContain(
      'Permission: Deploy payouts'
    )
    const inThread = db.listJournal({ address: 'acme-api/payouts', withoutUnsentWords: true })
    expect(inThread).toHaveLength(2)
    expect(JSON.stringify(inThread)).not.toContain(note)
    expect(db.listJournal({ source: HQ_PERMISSION_RESEND_SOURCE })).toMatchObject([
      { status: 'open', body: expect.stringContaining(note) }
    ])
  })

  it('lets HQ+ read one room in full and records that it did', async () => {
    await service.sync()
    const acme = await service.events({ sessionId: 'claude_hq', room: 'acme', kind: 'review.*' })
    expect(acme).toMatchObject({ scope: 'room', room: 'acme', roomName: 'Acme' })
    if (acme.scope === 'room') {
      expect(acme.entries.map((entry) => [entry.title, entry.needs])).toEqual([
        ['[P1] Retry the refund call once', 'agent:new']
      ])
      expect(acme.entries[0].body).toContain('src/refunds.ts:10-12')
    }
    expect(db.listJournal({ kind: 'cross-read' })).toMatchObject([
      { workspace: '_all', title: 'HQ+ read room acme', sessionId: 'claude_hq' }
    ])
  })

  it('keeps every row in its room while a workspace file cannot be read', async () => {
    await service.sync()
    const before = db.listJournal({ workspaces: ['acme'], limit: 500 }).length
    await writeFile(join(hq, 'workspaces/acme/workspace.yaml'), 'name: [unclosed\n')
    clock += 2 * 60_000
    expect(await service.sync()).toEqual({ added: 0, settled: 0, moved: 0 })
    expect(db.listJournal({ workspaces: ['acme'], limit: 500 })).toHaveLength(before)
    const kite = await service.events({ sessionId: 'claude_kite' })
    expect(kite.scope === 'room' && kite.entries.every((e) => e.workspace === 'hobby')).toBe(true)
  })

  it('adds no second row for a turn the chat reported itself', async () => {
    db.recordJournal([
      {
        workspace: 'hobby',
        kind: 'chat.report',
        at: Date.now(),
        project: 'kite',
        address: 'kite/kite-colours',
        sessionId: 'claude_kite',
        personId: null,
        title: 'Palette in one file',
        needs: 'nobody',
        status: 'done',
        replyTo: null,
        refKind: 'session',
        refId: 'claude_kite',
        source: 'chat-report',
        dedupeKey: 'chat-report:claude_kite:1'
      }
    ])
    await service.sync()
    expect(db.listJournal({ kind: 'chat.report' }).map((entry) => entry.source)).toEqual([
      'chat-report'
    ])
  })

  it('writes nothing while the owner has the journal off', async () => {
    journalOn = false
    expect(await service.sync()).toEqual({ added: 0, settled: 0, moved: 0 })
    expect(db.listJournal()).toEqual([])
  })

  it('tells a chat where it works', async () => {
    await service.sync()
    expect(await service.whoami({ sessionId: 'claude_kite' })).toMatchObject({
      overview: false,
      room: 'hobby',
      roomName: 'Hobby',
      project: 'kite',
      mcpHidden: ['claude_ai_Acme*', 'acme_crm']
    })
    expect((await service.space({ sessionId: 'claude_kite' })).space?.mcpDeny).toEqual([
      'claude.ai Acme*',
      'acme_crm'
    ])
    const hq = await service.whoami({ sessionId: 'claude_hq' })
    expect(hq.overview).toBe(true)
    expect(hq.mcpHidden).toEqual([])
    expect((await service.space({ sessionId: 'claude_hq' })).space).toBeNull()
  })
})
