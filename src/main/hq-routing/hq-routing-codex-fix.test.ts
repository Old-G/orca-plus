import { describe, expect, it } from 'vitest'
import { HQ_AUTONOMY_REFUSED_NOTE, parseHqAutonomy } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { codexReviewJournal } from '../hq-journal/hq-journal-codex-review'
import { parseHqRouting } from './hq-routing-rules'
import { hqCodexFixFollowUp, hqCodexFixPrompt, planHqCodexFix } from './hq-routing-codex-fix'
import { planHqReportFix } from './hq-routing-report-fix'

const prompt = (project: string, level: number): string =>
  hqCodexFixPrompt({
    projectName: project,
    project,
    address: `${project}/codex-fix-2026-11-25`,
    level,
    findings: [],
    commits: []
  })

// 25.11 (итоги дня №1): the owner wrote «да, вливай и выкатывай» to fixing chats six times in a day.
describe('the fixing chat at level 3', () => {
  it('merges through the merge slot and deploys by itself once the head is green and Codex has no blockers', () => {
    const text = prompt('flowbridge', 3)
    expect(text).toContain('«да» владельца не ждёшь')
    expect(text).toContain('Пайплайн на голове зелёный и у Codex нет блокеров')
    expect(text).toContain('orca hq merge-slot take flowbridge')
    expect(text).toContain('`lh-server-ssh`')
    expect(text).toContain('«Выкачено, проверено <что увидел>»')
    expect(text).not.toContain('ни при каком уровне')
  })

  it('after the rebase in the merge slot merges only a head that passed the pipeline and the review', () => {
    const text = prompt('flowbridge', 3)
    expect(text).toContain('дождись зелёного пайплайна (все обязательные проверки) на новой голове')
    expect(text).toContain('Третьего круга нет')
    expect(text).not.toContain('до 3 кругов')
    expect(text).toContain('вливаешь только ту голову, что прошла пайплайн. Сверь дифф')
    expect(text).toContain('ревью этих строк не видело')
    expect(text).toContain('старый вердикт («ревью уже было», даже с кодом 0)')
    expect(text).toContain('сначала заведи задачу на остаток')
    expect(text).toContain('здесь не воспроизвести')
    expect(text).toContain('продлевай слот `orca hq merge-slot take flowbridge` каждые 10 минут')
  })

  it('reads the level again before merging and deploying, and a follow-up says the level now', () => {
    expect(prompt('flowbridge', 3)).toContain(
      'Перед вливанием и перед выкаткой перечитай уровень: `orca hq context --project flowbridge`'
    )
    const followUp = (level: number): string =>
      hqCodexFixFollowUp({
        findings: [],
        commits: [],
        project: 'flowbridge',
        address: 'flowbridge/codex-fix-2026-11-25',
        level
      })
    expect(followUp(2)).toContain('Уровень проекта сейчас 2, это важнее первого сообщения')
    expect(followUp(2)).toContain('не вливай')
    expect(followUp(2)).not.toContain('lh-server-ssh')
    // Why: a chat opened below 3 has no shipping steps of its own; the follow-up brings them.
    expect(followUp(3)).toContain('`lh-server-ssh`')
    expect(followUp(3)).toContain('Ответ не «slot renewed»')
  })

  it('still asks the owner about the production database, money and a head that stays red', () => {
    const text = prompt('flowbridge', 3)
    expect(text).toContain(
      'orca hq report --address flowbridge/codex-fix-2026-11-25 --done "<что готово>" --ask "Влить и выкатить <MR>?"'
    )
    // Codex 05.12, round 12: what ships with the fix (others' unshipped commits) counts too.
    expect(text).toMatch(
      /только если: уровень фиксера ниже 3 \(шаг 6\); правка или то, что уйдёт на прод вместе с ней, трогает прод-БД .* или деньги/
    )
    expect(text).toContain('после твоих починок пайплайн или ревью всё ещё красные')
  })

  // 05.12, owner: «всегда выкатывать, сразу заливать на prod и закрывать задачи; чат — в done».
  it('takes a deploy from CI on merge as the deploy, closes the task and lets Orca+ close the chat', () => {
    const text = prompt('flowbridge', 3)
    expect(text).not.toMatch(/спроси[^\n]*выкатывает прод из CI/)
    expect(text).toContain('Вливание само катит прод из CI — это и есть выкатка')
    expect(text).toContain('Выкатка проверена — задачу трекера по этим коммитам')
    expect(text).toContain('Не выкачено — задачу не закрывай')
    expect(text).toContain('Последней строкой — «Чат можно закрывать»')
  })

  it('merges Orca+ but leaves its ship to the next one, since a ship restarts the app', () => {
    const text = prompt('orca-custom', 3)
    expect(text).toContain('Orca+ не выкатывай')
    expect(text).not.toContain('lh-server-ssh')
    // Codex 05.12: merge-only, so the task closes on the merge and says the ship comes later.
    expect(text).toContain('8. Влито — задачу трекера')
    expect(text).toContain('«выкатка — со следующей выкаткой Orca+»')
    expect(text).not.toContain('Не выкачено — задачу не закрывай')
  })

  it('below level 3 keeps production for the owner and does not merge', () => {
    const text = prompt('lh-it-hub', 2)
    expect(text).toContain('не вливай')
    expect(text).toContain('только после «да» владельца')
    expect(text).not.toContain('lh-server-ssh')
    expect(text).toContain('последней строкой «Чат можно закрывать»')
  })
})

describe('the fixing chat level', () => {
  const finding = (id: string, project: string): HqJournalEntry =>
    ({ id, project, workspace: 'acme', address: null, title: `[P1] ${id}` }) as HqJournalEntry

  it('comes from codex_fix for an unlisted project and from the project line when it has one', () => {
    const { actions } = planHqReportFix({
      now: Date.parse('2026-12-05T20:00:00'),
      findings: [finding('e-1', 'acme-api'), finding('e-2', 'acme-hub')],
      autonomy: parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects:\n  acme-hub: 2'),
      today: new Map(),
      settled: new Map()
    })
    expect(actions.map((action) => [action.project, action.level])).toEqual([
      ['acme-api', 3],
      ['acme-hub', 2]
    ])
  })

  // Codex 05.12, round 9: an unquoted `*-check` is not YAML; the owner sees why fixing chats only ask.
  it('asks first and says the file is the reason when autonomy.yaml does not match its format', () => {
    const { actions } = planHqReportFix({
      now: Date.parse('2026-12-05T20:00:00'),
      findings: [finding('e-1', 'acme-api')],
      autonomy: parseHqAutonomy('default: 2\nremote_no_approve:\n  containers: *-check, *-shadow'),
      today: new Map(),
      settled: new Map()
    })
    expect(actions).toMatchObject([
      {
        project: 'acme-api',
        kind: 'suggest',
        level: 0,
        note: HQ_AUTONOMY_REFUSED_NOTE,
        refused: true
      }
    ])
  })
})

// Owner 20.12 (replaces 09.12 «only on a separate ask»): P2 are fixed too, after P0/P1 in the same chat.
describe('«Fix now» on a report', () => {
  const finding = (id: string, project: string, title: string): HqJournalEntry =>
    ({ id, project, workspace: 'acme', address: null, title }) as HqJournalEntry
  const plan = (findings: HqJournalEntry[]) =>
    planHqReportFix({
      now: Date.parse('2026-12-20T20:30:00'),
      findings,
      autonomy: parseHqAutonomy('default: 1\ncodex_fix: 3'),
      today: new Map(),
      settled: new Map()
    })

  it('hands P0–P2 to one chat per project, P2 after P1, and counts only P3 and unlevelled as left', () => {
    const { actions, minorLeft } = plan([
      finding('e-1', 'acme-api', '[P2] Log line repeats the amount'),
      finding('e-2', 'acme-api', '[P1] Refund cap bypassed'),
      finding('e-3', 'acme-hub', '[P3] Typo in the help text'),
      finding('e-4', 'acme-hub', 'No level at all'),
      finding('e-5', 'kite', '[P2] Wrong total in the digest')
    ])
    expect(actions.map((action) => [action.project, action.kind, action.findings])).toEqual([
      ['acme-api', 'open', ['e-2', 'e-1']],
      ['kite', 'open', ['e-5']]
    ])
    expect(minorLeft).toBe(2)
  })

  // Codex-fix-skip (18.12): Fixer fixes these projects; Orca+ opens no chat and no card for them.
  it('«Fix now» passes over a project in codex_fix_skip and still takes the others', () => {
    const { actions, handled, minorLeft } = planHqReportFix({
      now: Date.parse('2026-12-18T20:00:00'),
      findings: [finding('e-1', 'acme-api', '[P1] a'), finding('e-2', 'acme-hub', '[P1] b')],
      autonomy: parseHqAutonomy('default: 1\ncodex_fix: 3\ncodex_fix_skip:\n  - acme-api'),
      today: new Map(),
      settled: new Map()
    })
    expect(actions.map((action) => action.project)).toEqual(['acme-hub'])
    expect(handled).toEqual([])
    expect(minorLeft).toBe(0)
  })
})

// Owner 20.12: «сделай чтобы P2 тоже фиксились сами» — the evening report's P2 reach the fixing chat.
describe('the evening run', () => {
  const REPORT = [
    '## acme-api · 2 commits',
    '- **[P2] Log line repeats the amount** — `src/pay.ts:10-12`',
    '  Class: duplicate-log. Trigger: every refund. Harm: support sees two lines.',
    '- **[P1] Refund cap bypassed** — `src/refund.ts:4-9`',
    '  Class: missing-check. Any refund over the cap goes through.',
    '- **[P3] Typo** — `src/help.ts:1`',
    '  Class: typo. Help text.'
  ].join('\n')
  const rows = codexReviewJournal('codex-review-2026-12-20T18-30.md', REPORT, () => ({
    hq: false,
    room: 'acme',
    project: 'acme-api',
    firm: true
  })).map((row, index) => ({ ...row, id: `e-${index + 1}` }) as HqJournalEntry)

  it('opens one chat with P1 first and P2 after it; P3 stays a note', () => {
    expect(rows.map((row) => [row.title.slice(0, 4), row.status])).toEqual([
      ['[P2]', 'open'],
      ['[P1]', 'open'],
      ['[P3]', 'done']
    ])
    const actions = planHqCodexFix({
      routing: parseHqRouting(
        'review.finding:\n  - when: {sev: [P0, P1, P2]}\n    at: "19:00"\n    do: open_session\n'
      ),
      now: Date.parse('2026-12-20T19:05:00'),
      findings: rows.filter((row) => row.status === 'open'),
      autonomy: parseHqAutonomy('default: 1\ncodex_fix: 3'),
      today: new Map(),
      freePercent: 80,
      manual: false
    })
    expect(actions.map((action) => [action.project, action.kind, action.findings])).toEqual([
      ['acme-api', 'open', ['e-2', 'e-1']]
    ])
  })

  it('with the Claude limit unread, the one chat goes to the project with a P1, not an earlier P2-only one', () => {
    const entry = (id: string, project: string, title: string): HqJournalEntry =>
      ({
        id,
        project,
        workspace: 'acme',
        address: null,
        title,
        status: 'open',
        at: 0
      }) as HqJournalEntry
    const actions = planHqCodexFix({
      routing: parseHqRouting('review.finding:\n  - when: {sev: [P1, P2]}\n    do: open_session\n'),
      now: Date.parse('2026-12-20T19:05:00'),
      findings: [entry('e-1', 'kite', '[P2] a'), entry('e-2', 'acme-api', '[P1] b')],
      autonomy: parseHqAutonomy('default: 1\ncodex_fix: 3'),
      today: new Map(),
      freePercent: null,
      manual: false
    })
    expect(actions.map((action) => [action.project, action.kind])).toEqual([
      ['kite', 'wait'],
      ['acme-api', 'open']
    ])
  })
})
