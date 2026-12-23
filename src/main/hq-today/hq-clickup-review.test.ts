import { bindIncomingHold } from './hq-incoming-hold'
import { bindHqRouterMode } from './hq-router-mode'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqSlackScoutDraft } from '../../shared/hq-slack-scout'
import { readHqSlackScout } from './hq-slack-scout'
import {
  replyHqClickUpReview,
  routeHqClickUpReviews,
  startHqClickUpReview,
  type HqClickUpReviewDeps
} from './hq-clickup-review'

const NOW = Date.parse('2026-10-19T12:00:00Z')

let hq: string

const card = (id: string): HqSlackScoutDraft => ({
  id,
  source: 'clickup',
  clickupTaskId: 't1',
  kind: 'fyi',
  channelName: 'ClickUp · DEV-1',
  author: '',
  permalink: 'https://app.clickup.com/t/t1',
  quote: 'Step 3',
  ask: 'Разобрать: новые шаги',
  title: 'Смена частоты',
  description: '',
  project: 'acme_support_service',
  needsReview: true,
  foundAt: '2026-10-19T11:00:00Z'
})

async function writeCards(cards: HqSlackScoutDraft[], config = ''): Promise<void> {
  await writeFile(join(hq, 'slack-scout', 'clickup-triage.json'), JSON.stringify({ drafts: cards }))
  await writeFile(join(hq, 'slack-scout', 'config.yaml'), config)
}

function deps(over: Partial<HqClickUpReviewDeps> = {}): HqClickUpReviewDeps & {
  launch: ReturnType<typeof vi.fn>
  limit: ReturnType<typeof vi.fn>
  deliver: ReturnType<typeof vi.fn>
} {
  return {
    workspaceFor: async () => ({ worktreeId: 'repo::/p', name: 'acme_support_service' }),
    freePercent: () => 80,
    now: () => NOW,
    ...over,
    launch: vi.fn(async () => ({ ok: true as const, sessionId: 's1', tabId: 'tab-1' })),
    limit: vi.fn(async () => true),
    deliver: vi.fn(async () => true)
  }
}

async function shown() {
  const scout = await readHqSlackScout(hq, () => NOW)
  return scout.ok ? scout.drafts : []
}

beforeEach(async () => {
  hq = await mkdtemp(join(tmpdir(), 'hq-review-'))
  await mkdir(join(hq, 'slack-scout'), { recursive: true })
})

afterEach(async () => {
  bindIncomingHold(undefined)
  bindHqRouterMode(null)
  await rm(hq, { recursive: true, force: true })
})

describe('«Разобрать»', () => {
  it('starts a chat in the task’s project, then shows its draft as the card’s answer', async () => {
    await writeCards([card('c1')])
    const d = deps()
    expect(await startHqClickUpReview(hq, 'c1', d)).toEqual({
      ok: true,
      worktreeId: 'repo::/p',
      tabId: 'tab-1'
    })
    expect(d.launch).toHaveBeenCalledWith('repo::/p')
    expect(d.limit).toHaveBeenCalledWith('s1')
    expect(d.deliver).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('orca pulse review reply --task t1'),
      expect.any(Function)
    )
    expect(d.limit.mock.invocationCallOrder[0]).toBeLessThan(
      d.deliver.mock.invocationCallOrder[0] ?? 0
    )
    expect((await shown())[0]?.review?.state).toBe('running')

    // A second click finds the same chat instead of starting another.
    await startHqClickUpReview(hq, 'c1', d)
    expect(d.launch).toHaveBeenCalledOnce()

    expect(
      await replyHqClickUpReview(hq, { taskId: 't1', reply: 'Это to do.' }, () => NOW)
    ).toEqual({ ok: true })
    expect((await shown())[0]).toMatchObject({ kind: 'answer', description: 'Это to do.' })
  })

  it('does not hand off a ClickUp review when manual approval starts during native admission', async () => {
    await writeCards([card('c1')])
    let active = false
    let committed = false
    bindIncomingHold({ active: () => active, held: () => false })
    const result = await startHqClickUpReview(hq, 'c1', {
      ...deps(),
      deliver: async (_id, _prompt, validate) => {
        validate()
        active = true
        validate()
        committed = true
        return true
      }
    })
    expect(result.ok).toBe(false)
    expect(committed).toBe(false)
    expect((await shown())[0]?.review).toBeUndefined()
  })

  it('gives the chat no task when it cannot be switched to Auto', async () => {
    await writeCards([card('c1')])
    const d = deps()
    d.limit.mockResolvedValue(false)
    expect(await startHqClickUpReview(hq, 'c1', d)).toMatchObject({ ok: false })
    expect(d.deliver).not.toHaveBeenCalled()
    expect((await shown())[0]?.review).toBeUndefined()
  })

  it('refuses a draft for a task nobody is looking into', async () => {
    expect(await replyHqClickUpReview(hq, { taskId: 'tX', reply: 'x' }, () => NOW)).toMatchObject({
      ok: false
    })
  })

  it('sends a later change of the task to its open chat', async () => {
    await writeCards([card('c1')])
    const d = deps()
    await startHqClickUpReview(hq, 'c1', d)
    await replyHqClickUpReview(hq, { taskId: 't1', reply: 'old' }, () => NOW)

    await writeCards([card('c2')])
    await routeHqClickUpReviews(hq, [card('c2')], d)
    expect(d.deliver).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('новые изменения'),
      expect.any(Function)
    )
    expect(d.launch).toHaveBeenCalledOnce()
    const [next] = await shown()
    expect(next).toMatchObject({ id: 'c2', kind: 'fyi', review: { state: 'running' } })
    const file = JSON.parse(await readFile(join(hq, 'slack-scout', 'clickup-reviews.json'), 'utf8'))
    expect(file.t1.reply).toBeUndefined()
  })

  it('autostarts only where config.yaml switched it on', async () => {
    const d = deps()
    await writeCards([card('c1')])
    await routeHqClickUpReviews(hq, [card('c1')], d)
    expect(d.launch).not.toHaveBeenCalled()

    await writeCards([card('c1')], 'clickup_review_autostart: [acme_support_service]\n')
    await routeHqClickUpReviews(hq, [card('c1')], d)
    expect(d.launch).toHaveBeenCalledOnce()
    const file = JSON.parse(await readFile(join(hq, 'slack-scout', 'clickup-reviews.json'), 'utf8'))
    expect(file.t1).toMatchObject({ auto: true, sessionId: 's1', cardId: 'c1' })
  })

  it('manual mode starts no ClickUp review by itself', async () => {
    const d = deps()
    await writeCards([card('c1')], 'clickup_review_autostart: [acme_support_service]\n')
    bindHqRouterMode(() => ({ hqRouterMode: 'manual', hqRouterModeAt: 1 }))
    await routeHqClickUpReviews(hq, [card('c1')], d)
    expect(d.launch).not.toHaveBeenCalled()
    expect((await shown())[0]).toMatchObject({ id: 'c1', needsReview: true })

    expect(await startHqClickUpReview(hq, 'c1', d)).toMatchObject({ ok: true })
    expect(d.deliver).toHaveBeenCalledOnce()

    await writeCards([card('c2')], 'clickup_review_autostart: [acme_support_service]\n')
    await routeHqClickUpReviews(hq, [card('c2')], d)
    expect(d.launch).toHaveBeenCalledOnce()
    expect(d.deliver).toHaveBeenCalledOnce()
  })

  it('a change made in Manual starts nothing after the return to Auto', async () => {
    const d = deps()
    const config = 'clickup_review_autostart: [acme_support_service]\n'
    bindHqRouterMode(() => ({ hqRouterMode: 'auto', hqRouterModeAt: 1 }))
    const byHand = { ...card('c1'), byHand: true }
    await writeCards([byHand], config)
    await routeHqClickUpReviews(hq, [byHand], d)
    expect(d.launch).not.toHaveBeenCalled()
    expect((await shown())[0]).toMatchObject({ id: 'c1', needsReview: true })
    expect(await startHqClickUpReview(hq, 'c1', d)).toMatchObject({ ok: true })
  })

  it('Manual pressed while the ClickUp review starts keeps the task out of the chat', async () => {
    let mode: 'auto' | 'manual' = 'auto'
    bindHqRouterMode(() => ({ hqRouterMode: mode, hqRouterModeAt: 1 }))
    const discard = vi.fn(async () => undefined)
    const d = { ...deps(), discard }
    d.limit.mockImplementation(async () => {
      mode = 'manual'
      return true
    })
    await writeCards([card('c1')], 'clickup_review_autostart: [acme_support_service]\n')
    await routeHqClickUpReviews(hq, [card('c1')], d)
    expect(d.deliver).not.toHaveBeenCalled()
    expect(discard).toHaveBeenCalledWith('repo::/p', expect.objectContaining({ sessionId: 's1' }))
    expect((await shown())[0]?.review).toBeUndefined()
  })
})
