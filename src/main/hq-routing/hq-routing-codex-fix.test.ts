import { describe, expect, it } from 'vitest'
import { HQ_AUTONOMY_REFUSED_NOTE, parseHqAutonomy } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { hqCodexFixFollowUp, hqCodexFixPrompt, planHqReportFix } from './hq-routing-codex-fix'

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

  // Codex 07.12 r2: a closing keyword in a commit reaching the default branch closes the task before the deploy.
  it('keeps closing keywords out of commits and the merge message too, not only the MR', () => {
    const text = prompt('flowbridge', 3)
    expect(text).toContain('ни в сообщениях коммитов, ни в сообщении вливания (squash/merge)')
  })

  it('after the rebase in the merge slot merges only a head that passed the pipeline and the review', () => {
    const text = prompt('flowbridge', 3)
    expect(text).toContain('дождись зелёного пайплайна (все обязательные проверки) на новой голове')
    expect(text).toContain('повтори ревью Codex на ней')
    expect(text).toContain('вливаешь только ту голову, что прошла пайплайн и ревью')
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
