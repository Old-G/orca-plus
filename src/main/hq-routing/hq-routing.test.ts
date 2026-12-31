import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HQ_JOURNAL_KIND } from '../../shared/hq-journal'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { codexReviewJournal } from '../hq-journal/hq-journal-codex-review'
import { journalEntryAsInput, type HqJournalPlacer } from '../hq-journal/hq-journal-adapters'
import { parseHqAutonomy } from '../../shared/hq-autonomy'
import { hqFindingKey, hqReviewedCommits, planHqCodexFix } from './hq-routing-codex-fix'
import { parseHqRouting } from './hq-routing-rules'
import type { HqFixerStart } from './hq-fixer-start'
import { createHqRouting, type HqRoutingService } from './hq-routing'

const REPORT_NAME = 'codex-review-2026-10-24T18-50.md'
const REPORT = `# Codex за день — Acme API, Kite — 24.10

## Acme API · коммитов: 2

- **[P1] Refund cap ignores partial refunds** — \`src/refund.ts:40-44\`
  A second partial refund passes the cap.
- **[P3] Log line repeats the amount** — \`src/refund.ts:51\`

Коммиты: \`1111111aaa\`, \`2222222bbb\`

## Kite · коммитов: 1

- **[P0] Token written to the log** — \`src/auth.ts:9\`

Коммиты: \`3333333ccc\`
`
const ROUTING = `review.finding:
  - when: {sev: [P0, P1]}
    at: "19:00"
    do: open_session
    since: 2026-10-24
  - when: {sev: [P2]}
    do: collect
`
const AUTONOMY = 'default: 1\nprojects:\n  kite: 0\n'
// The report shape since hq-review-ship: labelled sections, the bug class first in the body.
const roundReport = (round: number): string => `# Codex за день — Acme API — 2${round}.10

## Acme API · коммитов: 1

### Important — чинить

- **[P1] Refund cap bypassed, round ${round}** — \`src/refund.ts:${40 + round}-${44 + round}\`
  Class: refund-cap-bypass. A second partial refund passes the cap.

### Pre-existing — было до этих коммитов, не блокирует, больше не повторится

- [P1] Rounding drops a cent — \`src/round.ts:3\` · rounding

Коммиты: \`5555555eee\`
`
const at = (hours: number, minutes = 0): number => new Date(2026, 9, 24, hours, minutes).getTime()

let db: PulseDb
let clock: number
let routing: HqRoutingService
let launched: { repoId: string; name: string; baseBranch?: string }[]
let delivered: { sessionId: string; prompt: string }[]
let launchError: string | null
let free: number | null
let limitFails: boolean
let workspaceGone: boolean
let files: Record<string, string>
let starts: Record<string, HqFixerStart>
let onOpenMr: boolean | null
let refused: string[]
let inMr: string[]
let naps: number
let onDeliver: (sessionId: string) => void
let whileWaiting: (nap: number) => void
let launchGate: Promise<void> | null

beforeEach(() => {
  db = new PulseDb(':memory:')
  clock = at(18, 55)
  launched = []
  delivered = []
  launchError = null
  free = 80
  limitFails = false
  workspaceGone = false
  starts = {}
  onOpenMr = null
  refused = []
  inMr = []
  naps = 0
  onDeliver = () => {}
  whileWaiting = () => {}
  launchGate = null
  const rooms: Record<string, string> = { 'Acme API': 'acme-api', Kite: 'kite' }
  db.recordJournal(
    codexReviewJournal(REPORT_NAME, REPORT, ({ project }) => ({
      room: project === 'Kite' ? 'hobby' : 'acme',
      project: rooms[project ?? ''] ?? null,
      hq: false,
      firm: true
    }))
  )
  files = {
    '/hq/routing.yaml': ROUTING,
    '/hq/autonomy.yaml': AUTONOMY,
    [`/hq/updates/${REPORT_NAME}`]: REPORT
  }
  routing = createHqRouting({
    enabled: () => true,
    hqPath: () => '/hq',
    readText: async (path) => files[path] ?? null,
    pulse: {
      list: (query) => db.listJournal(query),
      record: (inputs) => db.recordJournal(inputs),
      releaseFindings: (ids, address) => db.releaseJournalAddress(ids, address),
      noteSessions: (inputs) => db.noteSessions(inputs),
      releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at)
    },
    workspaceFor: async (project) =>
      project === 'acme-api' && !workspaceGone
        ? { repoId: 'r-api', repoPath: '/w/api', name: 'Acme API' }
        : null,
    baseBranch: async (_repo, commits) =>
      commits.includes('2222222bbb') ? 'feature/refunds' : null,
    launch: async (target) => {
      if (launchError) {
        return { ok: false, error: launchError }
      }
      launched.push(target)
      await launchGate
      return {
        ok: true,
        sessionId: `claude_fix${launched.length}`,
        worktreeId: 'r-api::/w/api-fix'
      }
    },
    limit: async () => !limitFails,
    nameChat: async () => {},
    deliver: async (sessionId, prompt) => {
      if (refused.includes(sessionId)) {
        return false
      }
      delivered.push({ sessionId, prompt })
      onDeliver(sessionId)
      return true
    },
    freePercent: () => free,
    fixerStart: async (sessionId) => starts[sessionId] ?? null,
    findingOpenMrCheck: () => async (_repo, finding) => {
      const onMr = inMr.some((title) => finding.body?.includes(title)) ? true : onOpenMr
      return {
        onMr,
        why: onMr === null ? 'git fetch failed' : null,
        commits: ['1111111aaa'],
        unlanded: [],
        main: 'origin/main'
      }
    },
    sleep: async (ms) => {
      clock += ms
      naps += 1
      whileWaiting(naps)
    },
    now: () => clock,
    log: () => {}
  })
})

afterEach(() => db.close())

/** The chat answered the task it was handed last. */
const onTask = (): HqFixerStart => ({
  state: 'started',
  prompt: delivered.at(-1)?.prompt ?? '',
  firstAnswered: true
})
const findings = () => db.listJournal({ kind: HQ_JOURNAL_KIND.reviewFinding, oldestFirst: true })

describe('HQ+ routing: Codex findings to a fixing chat', () => {
  it('waits for the hour, then opens one chat per project from the reviewed branch', async () => {
    expect((await routing.run()).actions).toEqual([])
    clock = at(21, 40)
    const result = await routing.run()
    expect(result.actions.map((action) => [action.project, action.kind])).toEqual([
      ['acme-api', 'open'],
      ['kite', 'suggest']
    ])
    expect(launched).toEqual([
      { repoId: 'r-api', name: 'codex-fix-2026-10-24-2140', baseBranch: 'feature/refunds' }
    ])
    const [refund, minor, token] = findings()
    expect(refund).toMatchObject({ address: 'acme-api/codex-fix-2026-10-24', status: 'open' })
    expect(minor).toMatchObject({ address: null, status: 'done' })
    expect(token.address).toBeNull()
    expect(delivered[0].prompt).toContain(refund.id)
    expect(delivered[0].prompt).toContain('A second partial refund passes the cap.')
    expect(delivered[0].prompt).not.toContain('Log line repeats')
    expect(db.getSession('claude_fix1')).toMatchObject({
      address: 'acme-api/codex-fix-2026-10-24',
      workspace: 'acme'
    })
    expect(db.listJournal({ kind: 'routing.action', needs: 'owner' })).toMatchObject([
      { project: 'kite', workspace: 'hobby' }
    ])

    clock = at(21, 45)
    const again = await routing.run()
    expect(again.actions.map((action) => action.kind)).toEqual(['suggest'])
    expect(launched).toHaveLength(1)
    expect(db.listJournal({ kind: 'routing.action', needs: 'owner' })).toHaveLength(1)
  })

  // Custom build (hq-chat-roles): an empty chat left on the thread would be continued with full access.
  it('gives the thread back when the fixing chat cannot be switched to Full access', async () => {
    clock = at(21, 40)
    limitFails = true
    const result = await routing.run()
    expect(result.actions[0]).toMatchObject({
      project: 'acme-api',
      note: 'the chat could not be switched to Full access'
    })
    expect(delivered).toEqual([])
    expect(db.getSession('claude_fix1')).toMatchObject({ address: null, state: 'closed' })
    expect(db.listSessionsByAddress('acme-api/codex-fix-2026-10-24')).toEqual([])
    expect(findings()[0]).toMatchObject({ address: null, status: 'open' })
  })

  it('takes nothing older than the rule, and waits while the Claude limit is low', async () => {
    clock = at(19, 5)
    free = 10
    expect(
      (await routing.run()).actions.find((action) => action.project === 'acme-api')
    ).toMatchObject({
      kind: 'wait',
      note: 'Claude limit 10% free < 20%'
    })
    expect(launched).toEqual([])
    const past = await routing.run({ dryRun: true, manual: true, since: at(19, 0) })
    expect(past.actions).toEqual([])
  })

  it('an unread Claude limit does not hold the evening back: one chat opens, no more', async () => {
    clock = at(19, 5)
    free = null
    expect(
      (await routing.run()).actions.find((action) => action.project === 'acme-api')
    ).toMatchObject({ kind: 'open', note: 'Claude usage is unread — one fixing chat this evening' })
    expect(launched).toHaveLength(1)
  })

  it('with the limit unread, a second project waits once a fixing chat is open today', () => {
    const routingRules = parseHqRouting(ROUTING)
    const [refund] = findings()
    const other = { ...refund, id: 'e-other', project: 'kite-api', address: null }
    const plan = planHqCodexFix({
      routing: routingRules,
      now: at(19, 30),
      findings: [refund, other],
      autonomy: parseHqAutonomy(AUTONOMY),
      today: new Map([['acme-api', { sessionId: 'claude_fix1', address: 'acme-api/codex-fix' }]]),
      freePercent: null,
      manual: false
    })
    expect(plan.map((action) => [action.project, action.kind])).toEqual([
      ['acme-api', 'continue'],
      ['kite-api', 'wait']
    ])
  })

  it('the evening plan leaves a project in codex_fix_skip to Fixer', () => {
    const [refund] = findings()
    const other = { ...refund, id: 'e-other', project: 'kite-api', address: null }
    const plan = planHqCodexFix({
      routing: parseHqRouting(ROUTING),
      now: at(19, 30),
      findings: [{ ...refund, address: null }, other],
      autonomy: parseHqAutonomy(`${AUTONOMY}\ncodex_fix_skip:\n  - acme-api`),
      today: new Map(),
      freePercent: 90,
      manual: false
    })
    expect(plan.map((action) => action.project)).toEqual(['kite-api'])
  })

  // Codex-fix-skip (owner 20.12): Fixer takes only open MRs; a finding in commits already on main has no other owner.
  it('a project in codex_fix_skip gets a fixing chat for commits on main, none for commits in an open MR', async () => {
    files['/hq/autonomy.yaml'] = `${AUTONOMY}codex_fix_skip:\n  - acme-api\n`
    clock = at(21, 40)
    onOpenMr = true
    expect((await routing.run()).actions.map((action) => action.project)).toEqual(['kite'])
    expect((await routing.run({ report: `updates/${REPORT_NAME}` })).actions).toEqual([
      expect.objectContaining({ project: 'kite' })
    ])
    onOpenMr = null
    const unclear = (await routing.run()).actions.find((action) => action.project === 'acme-api')
    expect(unclear).toMatchObject({ kind: 'wait', unclearMr: true })
    const card = () =>
      db.listJournal({ needs: 'owner:decide' }).filter((row) => row.project === 'acme-api')
    expect(card()).toHaveLength(1)
    expect(card()[0]).toMatchObject({ status: 'open', body: findings()[0].id })
    await routing.run()
    expect(card()).toHaveLength(1)
    expect(launched).toEqual([])
    onOpenMr = false
    expect((await routing.run()).actions.map((action) => [action.project, action.kind])).toEqual([
      ['acme-api', 'open'],
      ['kite', 'suggest']
    ])
    expect(launched).toEqual([
      { repoId: 'r-api', name: 'codex-fix-2026-10-24-2140', baseBranch: 'origin/main' }
    ])
    expect(delivered[0].prompt).toContain('Проверенные коммиты: 1111111aaa\n')
    expect(findings()[0]).toMatchObject({ address: 'acme-api/codex-fix-2026-10-24' })
    expect(card()[0]).toMatchObject({ status: 'done' })
  })

  it('a finding a start retry cannot place goes back to routing, not lost on the dead chat', async () => {
    files['/hq/autonomy.yaml'] = `${AUTONOMY}codex_fix_skip:\n  - acme-api\n`
    clock = at(21, 40)
    onOpenMr = false
    await routing.run()
    starts.claude_fix1 = { state: 'failed', prompt: 'the original task' }
    onOpenMr = null
    clock = at(21, 46)
    expect((await routing.run()).startFailed).toMatchObject([{ attempts: 0, state: 'waiting' }])
    expect(delivered).toHaveLength(1)
    expect(findings()[0]).toMatchObject({ address: null, status: 'open' })
    expect(db.listJournal({ needs: 'owner:decide' }).map((row) => row.body)).toContain(
      findings()[0].id
    )
    onOpenMr = false
    refused = ['claude_fix1']
    clock = at(21, 52)
    await routing.run()
    expect(launched).toHaveLength(2)
    expect(delivered.at(-1)).toMatchObject({ sessionId: 'claude_fix2' })
    // The replacement sits on the same address; the dead chat must not take its finding again.
    refused = []
    clock = at(21, 58)
    expect((await routing.run()).startFailed).toEqual([])
    expect(delivered).toHaveLength(2)
  })

  it('«Fix now» keeps a report open when the retry gives its finding back', async () => {
    files['/hq/autonomy.yaml'] = `${AUTONOMY}codex_fix_skip:\n  - acme-api\n`
    clock = at(21, 40)
    onOpenMr = false
    await routing.run()
    starts.claude_fix1 = { state: 'failed', prompt: 'the original task' }
    onOpenMr = null
    clock = at(21, 46)
    const result = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(result.handled).toEqual([])
    expect(result.actions).toContainEqual(
      expect.objectContaining({ kind: 'wait', unclearMr: true, findings: [findings()[0].id] })
    )
  })

  it('a failed launch tells the owner once and tries again within the hour', async () => {
    clock = at(19, 0)
    launchError = 'no repo'
    await routing.run()
    clock = at(19, 30)
    launchError = null
    expect((await routing.run()).actions[0]).toMatchObject({ kind: 'wait' })
    expect(db.listJournal({ needs: 'owner:decide' }).map((row) => row.title)).toContain(
      'Codex: 1 finding in acme-api — the fixing chat did not start: no repo'
    )
    clock = at(20, 1)
    expect((await routing.run()).actions[0]).toMatchObject({ kind: 'open' })
  })

  it('«Fix now» on a report takes the P0–P2 left, leaves P3 and names what a chat already has', async () => {
    clock = at(21, 40)
    await routing.run()
    const [refund] = findings()
    db.recordJournal([
      {
        workspace: 'acme',
        kind: 'entry.settled',
        project: 'acme-api',
        address: refund.address,
        sessionId: 'claude_fix1',
        personId: null,
        title: `Fixed: ${refund.title}`,
        needs: 'nobody',
        status: 'done',
        replyTo: refund.id,
        refKind: 'journal',
        refId: refund.id,
        links: [{ kind: 'commit', id: '6fca74d8ee' }],
        source: 'chat-settle',
        dedupeKey: `entry.settled:${refund.id}`
      }
    ])
    clock = at(22, 10)
    const result = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    // Why (owner 20.12): only a P3 is left; P2 go to the fixing chat (hq-routing-codex-fix.test.ts).
    expect(result.actions.map((action) => [action.project, action.kind])).toEqual([
      ['kite', 'suggest']
    ])
    expect(result.minorLeft).toBe(1)
    expect(delivered.some((item) => item.prompt.includes('Log line repeats the amount'))).toBe(
      false
    )
    expect(findings()[1]).toMatchObject({ address: null })
    expect(result.handled).toEqual([
      {
        project: 'acme-api',
        title: '[P1] Refund cap ignores partial refunds',
        address: 'acme-api/codex-fix-2026-10-24',
        commit: '6fca74d8ee'
      }
    ])
    const again = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(again.actions.map((action) => action.kind)).toEqual(['suggest'])
    expect(again.handled?.map((item) => item.title)).toEqual([
      '[P1] Refund cap ignores partial refunds'
    ])
    expect(again.minorLeft).toBe(1)
  })

  // Codex 07.12 r2: a day's «autonomy 0» card must not hide a later autonomy.yaml refusal under its title.
  it('a refusal after a level-0 suggestion the same day gets its own card', async () => {
    clock = at(21, 40)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    files['/hq/autonomy.yaml'] = 'default: 1\nprojects:\n  kite: 0\nbogus: 1\n'
    clock = at(21, 50)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    const titles = db
      .listJournal({ project: 'kite' })
      .map((row) => row.title)
      .filter((title) => title.startsWith('Codex:'))
    expect(titles.some((title) => title.includes('autonomy 0'))).toBe(true)
    expect(titles.some((title) => title.includes('autonomy.yaml refused'))).toBe(true)
    // one card to act on: the «autonomy 0» one is settled
    const open = db
      .listJournal({ project: 'kite', needs: 'owner:decide', status: 'open' })
      .map((row) => row.title)
    expect(open).toHaveLength(1)
    expect(open[0]).toContain('autonomy.yaml refused')
  })

  // Codex 08.12: the other way too — a fixed autonomy.yaml settles the refusal, whichever came first.
  it('a valid level 0 after a refusal the same day leaves one card, the level-0 one', async () => {
    const good = files['/hq/autonomy.yaml']
    const openCards = () =>
      db
        .listJournal({ project: 'kite', needs: 'owner:decide', status: 'open' })
        .map((row) => row.title)
    files['/hq/autonomy.yaml'] = 'default: 1\nprojects:\n  kite: 0\nbogus: 1\n'
    clock = at(21, 40)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    files['/hq/autonomy.yaml'] = good
    clock = at(21, 50)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(openCards()).toHaveLength(1)
    expect(openCards()[0]).toContain('autonomy 0')
    // level 0 → refusal → level 0 again: the settled level-0 card comes back as a new one
    files['/hq/autonomy.yaml'] = 'default: 1\nprojects:\n  kite: 0\nbogus: 1\n'
    clock = at(22, 0)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(openCards()).toHaveLength(1)
    expect(openCards()[0]).toContain('autonomy.yaml refused')
    files['/hq/autonomy.yaml'] = good
    clock = at(22, 10)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(openCards()).toHaveLength(1)
    expect(openCards()[0]).toContain('autonomy 0')
  })

  // Codex r2 08.12: the flip is read from the day's last card, open or not.
  it('a refusal comes back after the owner dismissed the level-0 card that settled the first one', async () => {
    const good = files['/hq/autonomy.yaml']
    const bad = 'default: 1\nprojects:\n  kite: 0\nbogus: 1\n'
    const openCards = () =>
      db.listJournal({ project: 'kite', needs: 'owner:decide', status: 'open' })
    files['/hq/autonomy.yaml'] = bad
    clock = at(21, 40)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    files['/hq/autonomy.yaml'] = good
    clock = at(21, 50)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    db.recordJournal(openCards().map((row) => journalEntryAsInput(row, { status: 'done' })))
    files['/hq/autonomy.yaml'] = bad
    clock = at(22, 0)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(openCards().map((row) => row.title)).toEqual([
      expect.stringContaining('autonomy.yaml refused')
    ])
  })

  // Codex r2 08.12: a repaired file that lets the project be fixed settles the refusal too.
  it('a repaired autonomy.yaml at level 1 settles the day’s refusal card', async () => {
    files['/hq/autonomy.yaml'] = 'default: 1\nprojects:\n  kite: 0\nbogus: 1\n'
    clock = at(21, 40)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    files['/hq/autonomy.yaml'] = 'default: 1\nprojects:\n  kite: 1\n'
    clock = at(21, 50)
    await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    const open = db
      .listJournal({ project: 'kite', needs: 'owner:decide', status: 'open' })
      .map((row) => row.title)
    expect(open.filter((title) => title.includes('autonomy.yaml refused'))).toEqual([])
  })

  it('«Fix now» opens a chat for the P1, not the P3, with the rules for merging alongside others', async () => {
    clock = at(10, 0)
    const result = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(result.actions.find((action) => action.project === 'acme-api')).toMatchObject({
      kind: 'open',
      findings: findings()
        .filter((finding) => finding.title.startsWith('[P1] Refund cap'))
        .map((finding) => finding.id)
    })
    expect(result.minorLeft).toBe(1)
    const prompt = delivered[0]?.prompt ?? ''
    expect(prompt).toContain('Refund cap ignores partial refunds')
    expect(prompt).not.toContain('Log line repeats the amount')
    expect(prompt).toContain('orca hq merge-slot take acme-api')
    expect(prompt).toContain('orca hq merge-slot release acme-api')
  })

  it('a finding back after three fixing chats goes to the owner to rethink, not to a fourth chat', async () => {
    const place: HqJournalPlacer = ({ project }) => ({
      room: 'acme',
      project: project === 'Acme API' ? 'acme-api' : null,
      hq: false,
      firm: true
    })
    for (const round of [1, 2, 3]) {
      const rows = codexReviewJournal(
        `codex-review-2026-10-2${round}T18-50.md`,
        roundReport(round),
        place
      )
      db.recordJournal(rows)
      const taken = findings().find((row) => row.title.endsWith(`round ${round}`))
      if (taken) {
        db.recordJournal([journalEntryAsInput(taken, { address: `acme-api/codex-fix-2${round}` })])
      }
    }
    db.recordJournal(codexReviewJournal('codex-review-2026-10-24T18-52.md', roundReport(4), place))
    const fourth = findings().find((row) => row.title.endsWith('round 4'))
    expect(fourth && hqFindingKey(fourth)).toBe('acme-api|src/refund.ts|refund-cap-bypass')
    expect(findings().some((row) => row.title.includes('Rounding'))).toBe(false)

    clock = at(21, 40)
    const result = await routing.run()
    expect(result.actions.find((action) => action.kind === 'rethink')).toMatchObject({
      project: 'acme-api',
      findings: [fourth?.id]
    })
    expect(launched).toHaveLength(1)
    expect(delivered[0].prompt).not.toContain('round 4')
    await routing.run()
    expect(
      db.listJournal({ needs: 'owner:decide' }).filter((row) => row.title.includes('rethink'))
    ).toMatchObject([
      {
        title:
          'Codex: rethink the approach — back after 3 fixes in acme-api: [P1] Refund cap bypassed, round 4'
      }
    ])
  })

  // Owner 11.12: Claude Code could not reach Anthropic, the chat ended startFailed with no reply, and the
  // findings sat as handled. Now the next passes hand it the same task again, then tell the owner.
  it('a fixing chat that never started gets the task again, up to three times, then a card', async () => {
    clock = at(21, 40)
    await routing.run()
    expect(delivered).toHaveLength(1)
    starts.claude_fix1 = { state: 'failed', prompt: 'the original task' }

    clock = at(21, 46)
    const first = await routing.run()
    expect(first.startFailed).toMatchObject([
      { project: 'acme-api', sessionId: 'claude_fix1', attempts: 1, state: 'retried' }
    ])
    // Same level as at launch, so the rebuilt task reads like the first one.
    expect(delivered.at(-1)).toEqual({ sessionId: 'claude_fix1', prompt: delivered[0].prompt })

    // «Fix now» does not list it as handled: no chat is working on it.
    clock = at(21, 47)
    const report = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(report.handled).toEqual([])
    expect(report.startFailed?.map((item) => item.state)).toEqual(['waiting'])

    clock = at(21, 49)
    expect((await routing.run()).startFailed?.map((item) => item.state)).toEqual(['waiting'])
    expect(delivered).toHaveLength(2)

    clock = at(21, 52)
    await routing.run()
    clock = at(21, 58)
    await routing.run()
    expect(delivered).toHaveLength(4)

    clock = at(22, 4)
    const last = await routing.run()
    expect(last.startFailed).toMatchObject([{ attempts: 3, state: 'gave_up' }])
    expect(last.problems.join('\n')).toContain('did not start after 3 retries')
    expect(delivered).toHaveLength(4)
    const card = () =>
      db
        .listJournal({ kind: 'routing.action', needs: 'owner' })
        .filter((row) => row.dedupeKey?.startsWith('routing:codex-fix-start-failed:'))
    expect(card()).toMatchObject([{ project: 'acme-api', status: 'open', needs: 'owner:decide' }])

    clock = at(22, 10)
    await routing.run()
    expect(delivered).toHaveLength(4)
    expect(card()).toHaveLength(1)
  })

  it('a fixing chat that started, or is still starting, is left alone', async () => {
    clock = at(21, 40)
    await routing.run()
    starts.claude_fix1 = { state: 'pending', prompt: 'the original task' }
    clock = at(21, 50)
    expect((await routing.run()).startFailed).toEqual([])
    starts.claude_fix1 = onTask()
    clock = at(22, 0)
    const report = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(report.handled?.map((item) => item.title)).toEqual([
      '[P1] Refund cap ignores partial refunds'
    ])
    expect(delivered).toHaveLength(1)
  })

  it('finds the commits the evening read for a finding, in both report shapes', () => {
    expect(hqReviewedCommits(REPORT, ['[P0] Token written to the log'])).toEqual(['3333333ccc'])
    expect(
      hqReviewedCommits('## Acme · `4444444ddd` Cap refunds\n\n- **[P1] Cap is off** — `a.ts`\n', [
        '[P1] Cap is off'
      ])
    ).toEqual(['4444444ddd'])
  })

  // Gate 12.12 P1-1: a chat whose start is not confirmed is not «handled»; the report stays open.
  it('Fix now lists a fixing chat that has not shown its start as unconfirmed, not handled', async () => {
    clock = at(21, 40)
    await routing.run()
    starts.claude_fix1 = { state: 'pending', prompt: 'the original task' }
    clock = at(21, 50)
    const report = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(report.handled).toEqual([])
    expect(report.startFailed?.map((item) => item.state)).toEqual(['unconfirmed'])
    expect(delivered).toHaveLength(1)
    // The ordinary pass leaves a still-starting chat alone.
    expect((await routing.run()).startFailed).toEqual([])
  })

  // Gate 12.12 P1-2: the retry is built for today's level, not the first prompt's.
  it('a retry carries the project level of now, not the old prompt', async () => {
    clock = at(21, 40)
    await routing.run()
    const first = delivered[0].prompt
    starts.claude_fix1 = { state: 'failed', prompt: first }
    files['/hq/autonomy.yaml'] = 'default: 3\n'
    clock = at(21, 46)
    await routing.run()
    expect(delivered).toHaveLength(2)
    const retry = delivered[1].prompt
    expect(retry).not.toBe(first)
    expect(retry).toContain('Orca+ · Codex: починить — Acme API')
    expect(retry).toContain('Refund cap')
    expect(retry).toContain('Уровень проекта 3: вливаешь и выкатываешь сам')
    expect(first).not.toContain('Уровень проекта 3')
  })

  it('a retry whose project is not open in Orca is skipped with the reason, not counted', async () => {
    clock = at(21, 40)
    await routing.run()
    starts.claude_fix1 = { state: 'failed', prompt: 'x' }
    workspaceGone = true
    clock = at(21, 46)
    const result = await routing.run()
    expect(delivered).toHaveLength(1)
    expect(result.startFailed).toMatchObject([{ attempts: 0, state: 'waiting' }])
    const rows = db.listJournal({ kind: 'routing.action' })
    expect(rows.some((row) => row.dedupeKey?.startsWith('routing:codex-fix-retry-skipped:'))).toBe(
      true
    )
    expect(rows.some((row) => row.dedupeKey?.startsWith('routing:codex-fix-retry:'))).toBe(false)
  })

  it('Fix now keeps a chat unconfirmed when its start is unreadable or its project went to level 0', async () => {
    clock = at(21, 40)
    await routing.run()
    clock = at(21, 50)
    const unreadable = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(unreadable.startFailed?.map((item) => item.state)).toEqual(['unconfirmed'])
    expect(unreadable.handled).toEqual([])
    starts.claude_fix1 = { state: 'failed', prompt: 'x' }
    files['/hq/autonomy.yaml'] = 'default: 0\n'
    clock = at(21, 56)
    const blocked = await routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
    expect(blocked.startFailed?.map((item) => item.state)).toEqual(['unconfirmed'])
    expect(delivered).toHaveLength(1)
  })

  const fixNow = () => routing.run({ manual: true, report: `updates/${REPORT_NAME}` })
  const session = (id: string) => ({
    project: 'acme-api',
    address: 'acme-api/codex-fix-2026-10-24',
    sessionId: id
  })

  // Owner 31.12: the card said «start not confirmed» while the chat it had opened was already working.
  it('Fix now waits for the chat it opened and says it works', async () => {
    clock = at(10, 0)
    whileWaiting = (nap) => {
      starts.claude_fix1 = nap < 3 ? { state: 'pending', prompt: 'x' } : onTask()
    }
    const result = await fixNow()
    expect(naps).toBe(3)
    expect(result.working).toEqual([session('claude_fix1')])
    expect(result.startFailed).toEqual([])
  })

  it('Fix now gives a silent chat back as unconfirmed, and the next press opens no second one', async () => {
    clock = at(10, 0)
    const first = await fixNow()
    expect(first.working).toEqual([])
    expect(first.startFailed?.map((item) => item.state)).toEqual(['unconfirmed'])
    expect(naps).toBeLessThanOrEqual(30)
    starts.claude_fix1 = onTask()
    const second = await fixNow()
    expect(launched).toHaveLength(1)
    expect(delivered).toHaveLength(1)
    expect(second.handled).toMatchObject([{ sessionId: 'claude_fix1' }])
  })

  it('a silent chat whose findings went back to routing is not called working', async () => {
    clock = at(10, 0)
    whileWaiting = () => {
      const held = findings().filter((finding) => finding.address !== null)
      const ids = held.map((finding) => finding.id)
      db.releaseJournalAddress(ids, 'acme-api/codex-fix-2026-10-24')
    }
    const result = await fixNow()
    // Codex 31.12: nobody holds the finding, so the report must not close.
    expect(result.startFailed).toMatchObject([{ state: 'returned', sessionId: 'claude_fix1' }])
    expect(result.working).toEqual([])
  })

  it('a reply to another message is not a start on the task', async () => {
    clock = at(10, 0)
    onDeliver = (sessionId) => {
      const task = delivered.at(-1)?.prompt ?? ''
      starts[sessionId] = { state: 'started', prompt: task, firstAnswered: false }
    }
    const result = await fixNow()
    expect(result.working).toEqual([])
    expect(result.startFailed?.map((item) => item.state)).toEqual(['unconfirmed'])
    starts.claude_fix1 = { ...starts.claude_fix1, firstAnswered: true }
    expect((await fixNow()).startFailed).toEqual([])
  })

  // Codex 31.12 (FX2): past the two-day look-back any chat counted as at work on the report's findings.
  it('a fixing chat opened days ago that never answered keeps the report open', async () => {
    clock = at(10, 0)
    await fixNow()
    starts.claude_fix1 = { state: 'pending', prompt: delivered[0].prompt }
    clock += 3 * 86_400_000
    const silent = await fixNow()
    expect(silent.handled).toEqual([])
    expect(silent.startFailed).toMatchObject([
      { state: 'unconfirmed', sessionId: 'claude_fix1', findings: [findings()[0].id] }
    ])
    starts.claude_fix1 = onTask()
    const answered = await fixNow()
    expect(answered.startFailed).toEqual([])
    expect(answered.handled).toHaveLength(1)
  })

  it('a finding queued behind the turn of today’s chat is not begun by the reply to its earlier task', async () => {
    clock = at(10, 0)
    const action = (sessionId: string, dedupeKey: string, ago: number) => ({
      ...journalEntryAsInput(findings()[0], { address: `acme-api/${sessionId}`, sessionId }),
      status: 'done' as const,
      needs: 'nobody',
      kind: 'routing.action',
      source: 'hq-routing',
      body: 'e-old',
      dedupeKey,
      at: clock - ago
    })
    db.recordJournal([
      action('claude_old', 'routing:codex-fix:claude_old', 3 * 86_400_000),
      action('claude_today', 'routing:codex-fix:claude_today', 7_200_000),
      // Codex 31.12: a retry is dated today, whatever day its chat is from; it does not take new findings.
      action('claude_old', 'routing:codex-fix-retry:claude_old:1', 3_600_000)
    ])
    const working = (answered: boolean): HqFixerStart => ({
      state: 'started',
      prompt: '- e-old · old',
      firstAnswered: true,
      followUps: delivered.map((item) => ({ text: item.prompt, answered }))
    })
    onDeliver = () => {
      starts.claude_today = working(false)
    }
    const queued = await fixNow()
    expect(delivered.map((item) => item.sessionId)).toEqual(['claude_today'])
    expect(queued.working).toEqual([])
    expect(queued.startFailed).toMatchObject([{ state: 'unconfirmed', sessionId: 'claude_today' }])

    starts.claude_today = working(true)
    const begun = await fixNow()
    expect([begun.startFailed, begun.handled?.length, delivered.length]).toEqual([[], 1, 1])
  })

  it('Fix now says at once that the chat it opened did not start', async () => {
    clock = at(10, 0)
    starts.claude_fix1 = { state: 'failed', prompt: 'x' }
    const result = await fixNow()
    expect(naps).toBe(0)
    expect(result.working).toEqual([])
    expect(result.startFailed?.map((item) => item.state)).toEqual(['waiting'])
  })

  it('Fix now tells a failed start in a project at level 0 from a chat still starting', async () => {
    clock = at(10, 0)
    await fixNow()
    starts.claude_fix1 = { state: 'failed', prompt: 'x' }
    files['/hq/autonomy.yaml'] = 'default: 0\n'
    naps = 0
    const result = await fixNow()
    expect(result.startFailed).toMatchObject([{ state: 'unconfirmed', failed: true }])
    expect(naps).toBe(0)
  })

  it('a chat sent its task again and answering is working, not lost from the result', async () => {
    clock = at(10, 0)
    await fixNow()
    starts.claude_fix1 = { state: 'failed', prompt: 'x' }
    clock = at(10, 10)
    onDeliver = (sessionId) => {
      starts[sessionId] = { state: 'pending', prompt: 'x' }
    }
    whileWaiting = () => {
      starts.claude_fix1 = onTask()
    }
    const result = await fixNow()
    expect(delivered).toHaveLength(2)
    expect(result.working).toEqual([session('claude_fix1')])
    expect(result.startFailed).toEqual([])
  })

  it('waiting for a start does not hold the five-minute pass', async () => {
    clock = at(10, 0)
    let timerPass: unknown = null
    whileWaiting = (nap) => {
      if (nap === 1) {
        timerPass = routing.run()
      }
      starts.claude_fix1 = onTask()
    }
    const result = await fixNow()
    expect(result.working).toHaveLength(1)
    expect(await timerPass).not.toHaveProperty('working')
  })

  it('a launch slower than two minutes is «starting», and a second press does not repeat it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      clock = at(10, 0)
      let open = (): void => {}
      launchGate = new Promise((resolve) => {
        open = resolve
      })
      const pressed = fixNow()
      await vi.advanceTimersByTimeAsync(121_000)
      const first = await pressed
      expect(first.actions.find((item) => item.project === 'acme-api')?.starting).toBe(true)
      expect(first.working).toEqual([])
      const second = await fixNow()
      expect(second.actions.find((item) => item.project === 'acme-api')?.starting).toBe(true)
      expect(launched).toHaveLength(1)
      open()
    } finally {
      vi.useRealTimers()
    }
  })
})
