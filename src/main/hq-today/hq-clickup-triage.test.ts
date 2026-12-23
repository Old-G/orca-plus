import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClickUpWatchedTask } from '../../shared/hq-clickup-changes'
import type { HqSlackScoutDraft } from '../../shared/hq-slack-scout'
import { joinHqKeptClickUpCards } from './hq-clickup-kept-cards'
import { bindHqRouterMode } from './hq-router-mode'
import { readHqSlackScout } from './hq-slack-scout'
import {
  applyClickUpChanges,
  runHqClickUpTriage,
  type HqClickUpTriageDeps
} from './hq-clickup-triage'

const OWNER = '100'
const T0 = 1_800_000_000_000
const HALF_HOUR = 30 * 60_000

let hq: string

beforeEach(async () => {
  hq = await mkdtemp(join(tmpdir(), 'hq-triage-'))
  await mkdir(join(hq, 'slack-scout'), { recursive: true })
  await mkdir(join(hq, 'triage'), { recursive: true })
  await writeFile(
    join(hq, 'slack-scout', 'config.yaml'),
    'clickup_triage_projects: [acme_support_service]\n'
  )
  await writeFile(join(hq, 'triage', 'acme_support_service.md'), 'Odoo пока не подключаем.\n')
})

afterEach(async () => {
  bindHqRouterMode(null)
  await rm(hq, { recursive: true, force: true })
})

function lucyTask(description: string, attachments: string[]): ClickUpWatchedTask {
  return {
    id: '86c166ft5',
    identifier: '86c166ft5',
    title: 'Change frequency',
    url: 'https://app.clickup.com/t/86c166ft5',
    listName: 'Onboarding template',
    creatorId: '88682116',
    watcherIds: ['700000002', OWNER],
    assigneeIds: [],
    createdAt: T0 - 1e10,
    updatedAt: T0,
    description,
    fields: '[]',
    attachments: attachments.map((id) => ({ id, userId: null }))
  }
}

function deps(
  tasks: () => ClickUpWatchedTask[],
  now: () => number,
  answer: string | null
): HqClickUpTriageDeps & { generate: ReturnType<typeof vi.fn> } {
  return {
    listUpdated: async () => ({ ownerId: OWNER, tasks: tasks() }),
    projects: async () => [{ slug: 'acme_support_service', about: 'Zenith, AI-поддержка' }],
    generate: vi.fn(async () =>
      answer === null ? { ok: false as const, error: 'down' } : { ok: true as const, text: answer }
    ),
    now
  }
}

const KNOWN = JSON.stringify([
  {
    taskId: '86c166ft5',
    project: 'acme_support_service',
    verdict: 'known',
    summary: 'Lucy дописала в инструкцию раздел про Odoo и два скрина',
    why: 'Odoo пока не подключаем',
    reply: 'Спасибо! Odoo мы пока не подключаем, Zenith меняет частоту только в Priority.'
  }
])

describe('runHqClickUpTriage', () => {
  it('learns the task first, lets Lucy’s edit settle, then raises one answer card', async () => {
    let now = T0
    let task = lucyTask('Step 1\nStep 8', [])
    const d = deps(
      () => [task],
      () => now,
      KNOWN
    )

    expect(await runHqClickUpTriage(hq, d)).toHaveLength(0)
    task = lucyTask('Step 1\nStep 8\nOdoo:\nFind "Recurring Plan"', ['a1', 'a2'])
    now += 10 * 60_000
    expect(await runHqClickUpTriage(hq, d)).toHaveLength(0)
    expect(d.generate).not.toHaveBeenCalled()

    now += HALF_HOUR
    expect(await runHqClickUpTriage(hq, d)).toHaveLength(1)
    expect(d.generate).toHaveBeenCalledOnce()
    expect(String(d.generate.mock.calls[0][0])).toContain('Odoo пока не подключаем.')

    const scout = await readHqSlackScout(hq, () => now)
    expect(scout.ok && scout.drafts).toEqual([
      expect.objectContaining({
        source: 'clickup',
        clickupTaskId: '86c166ft5',
        kind: 'answer',
        project: 'acme_support_service',
        description: expect.stringContaining('Odoo мы пока не подключаем'),
        quote: 'Odoo:\nFind "Recurring Plan"'
      })
    ])

    now += 15 * 60_000
    expect(await runHqClickUpTriage(hq, d)).toHaveLength(0)
    expect(d.generate).toHaveBeenCalledOnce()
  })

  it('sends noise to the quiet digest, not to a card', async () => {
    let now = T0
    let task = lucyTask('Step 1', [])
    const noise = JSON.stringify([{ taskId: '86c166ft5', verdict: 'noise', summary: 'опечатка' }])
    const d = deps(
      () => [task],
      () => now,
      noise
    )
    await runHqClickUpTriage(hq, d)
    task = lucyTask('Step 1\nStep 1a', [])
    now += 60_000
    await runHqClickUpTriage(hq, d)
    now += HALF_HOUR
    expect(await runHqClickUpTriage(hq, d)).toHaveLength(0)
    const scout = await readHqSlackScout(hq, () => now)
    expect(scout.ok && scout.drafts).toEqual([])
    expect(scout.ok && scout.quiet?.map((item) => item.summary)).toEqual(['опечатка'])
  })

  it('keeps a settled change for the next pass when the model fails', async () => {
    let now = T0
    let task = lucyTask('Step 1', [])
    const d = deps(
      () => [task],
      () => now,
      null
    )
    await runHqClickUpTriage(hq, d)
    task = lucyTask('Step 1\nStep 2', [])
    now += 60_000
    await runHqClickUpTriage(hq, d)
    now += HALF_HOUR
    await expect(runHqClickUpTriage(hq, d)).rejects.toThrow('down')
    const state = JSON.parse(
      await readFile(join(hq, 'slack-scout', 'clickup-changes.json'), 'utf8')
    )
    expect(state.pending).toHaveLength(1)
  })

  it('downgrades an answer for a project the triage is not switched on for', async () => {
    await writeFile(join(hq, 'slack-scout', 'config.yaml'), 'clickup_triage_projects: []\n')
    let now = T0
    let task = lucyTask('Step 1', [])
    const d = deps(
      () => [task],
      () => now,
      KNOWN
    )
    await runHqClickUpTriage(hq, d)
    task = lucyTask('Step 1\nOdoo:', [])
    now += 60_000
    await runHqClickUpTriage(hq, d)
    now += HALF_HOUR
    await runHqClickUpTriage(hq, d)
    const scout = await readHqSlackScout(hq, () => now)
    expect(scout.ok && scout.drafts.map((draft) => [draft.kind, draft.description])).toEqual([
      ['fyi', '']
    ])
  })

  it('marks a change that needs a look at code or data for «Разобрать»', async () => {
    let now = T0
    let task = lucyTask('Step 1', [])
    const review = JSON.stringify([
      {
        taskId: '86c166ft5',
        project: 'acme_support_service',
        verdict: 'review',
        summary: 'новые шаги',
        why: 'надо смотреть код'
      }
    ])
    const d = deps(
      () => [task],
      () => now,
      review
    )
    await runHqClickUpTriage(hq, d)
    task = lucyTask('Step 1\nStep 2', [])
    now += 60_000
    await runHqClickUpTriage(hq, d)
    now += HALF_HOUR
    const cards = await runHqClickUpTriage(hq, d)
    expect(cards).toEqual([
      expect.objectContaining({ kind: 'fyi', needsReview: true, ask: 'Разобрать: новые шаги' })
    ])
  })
})

describe('a card the router mode held', () => {
  const answer = (verdict: 'review' | 'noise' | 'info'): string =>
    JSON.stringify([
      {
        taskId: '86c166ft5',
        project: 'acme_support_service',
        verdict,
        summary: 'steps',
        why: 'code'
      }
    ])

  const draft = (id: string): HqSlackScoutDraft => ({
    id,
    clickupTaskId: 't1',
    channelName: '',
    author: '',
    permalink: '',
    quote: 'Step 2',
    title: 'Task',
    description: '',
    foundAt: '',
    needsReview: true
  })

  /** Two settled changes of one task; the second gets `verdict`. */
  async function twoChanges(verdict: 'review' | 'noise' | 'info', between: () => void) {
    let now = T0
    let text = 'Step 1'
    let said = answer('review')
    const d = deps(
      () => [lucyTask(text, [])],
      () => now,
      ''
    )
    d.generate.mockImplementation(async () => ({ ok: true as const, text: said }))
    const change = async (line: string) => {
      text += `\n${line}`
      now += 60_000
      await runHqClickUpTriage(hq, d)
      now += HALF_HOUR
      return runHqClickUpTriage(hq, d)
    }
    await runHqClickUpTriage(hq, d)
    const [first] = await change('Step 2')
    between()
    said = answer(verdict)
    await change('Step 3')
    const scout = await readHqSlackScout(hq, () => now)
    return { first, shown: scout.ok ? scout.drafts : [] }
  }

  const manual = () => bindHqRouterMode(() => ({ hqRouterMode: 'manual', hqRouterModeAt: 1 }))
  const auto = () => bindHqRouterMode(() => ({ hqRouterMode: 'auto', hqRouterModeAt: 1 }))

  it('gives its words to the next change, which stays by hand after a return to Auto', async () => {
    manual()
    const { shown } = await twoChanges('review', auto)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ quote: 'Step 2\nStep 3', needsReview: true, byHand: true })
  })

  it.each(['noise', 'info'] as const)('stays when the next change is %s', async (verdict) => {
    manual()
    const { first, shown } = await twoChanges(verdict, manual)
    expect(shown).toContainEqual(expect.objectContaining({ id: first?.id, quote: 'Step 2' }))
  })

  it('counts an edit made in Manual that the first look after the return to Auto finds', async () => {
    let now = T0
    let text = 'Step 1'
    const d = deps(
      () => [lucyTask(text, [])],
      () => now,
      answer('review')
    )
    await runHqClickUpTriage(hq, d)
    text += '\nStep 2'
    now += 15 * 60_000
    const picked = now - 60_000
    bindHqRouterMode(() => ({ hqRouterMode: 'auto', hqRouterModeAt: picked }))
    await runHqClickUpTriage(hq, d)
    now += HALF_HOUR
    expect(await runHqClickUpTriage(hq, d)).toEqual([expect.objectContaining({ byHand: true })])
  })

  it('stays beside the next card when only its own line tells the change', () => {
    const held = { ...draft('c1'), quote: '', ask: 'Look: a new screenshot' }
    const kept = new Set([held])
    expect(joinHqKeptClickUpCards(kept, draft('c2'), 100).quote).toBe('Step 2')
    expect([...kept]).toEqual([held])
  })

  it('is replaced as before with no mode picked', async () => {
    const { shown } = await twoChanges('review', () => undefined)
    expect(shown).toHaveLength(1)
    expect(shown[0]?.quote).toBe('Step 3')
    expect(shown[0]?.byHand).toBeUndefined()
  })
})

describe('applyClickUpChanges', () => {
  it('raises nothing when only fields changed, since which and to what is not known', () => {
    const before = { ...lucyTask('Steps', []), fields: '["a"]' }
    const learned = applyClickUpChanges(
      { lastCheckAt: T0, snapshots: {}, pending: [] },
      [before],
      OWNER,
      T0
    )
    const fieldsOnly = applyClickUpChanges(learned, [{ ...before, fields: '["b"]' }], OWNER, T0 + 1)
    expect(fieldsOnly.pending).toEqual([])
    const withText = applyClickUpChanges(
      fieldsOnly,
      [{ ...before, fields: '["c"]', description: 'Steps\nNew step' }],
      OWNER,
      T0 + 2
    )
    expect(withText.pending).toEqual([
      expect.objectContaining({ kinds: ['description', 'fields'], added: 'New step' })
    ])
  })
})
