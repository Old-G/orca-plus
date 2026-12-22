import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { effortByRules } from './effort-by-rules'
import {
  autoEffortMessageOptions,
  provideNativeChatAutoEffort,
  recentAutoEffortOutcomes,
  type NativeChatAutoEffortService
} from './native-chat-auto-effort'
import { modelEffortLevels } from './chat-model-effort-levels'

const user = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function serve(over: Partial<NativeChatAutoEffortService> = {}) {
  const pick = vi.fn(() => 'xhigh' as const)
  provideNativeChatAutoEffort({ enabled: () => true, pick, ...over })
  return pick
}

afterEach(() => provideNativeChatAutoEffort(null))

describe('chat auto effort', () => {
  it('sets the effort picked for the message', async () => {
    const pick = serve()
    const options = await autoEffortMessageOptions({
      provider: 'claude',
      options: { model: 'opus', effort: 'high' },
      body: user('да')
    })
    expect(options).toEqual({ model: 'opus', effort: 'xhigh' })
    expect(pick).toHaveBeenCalledWith('да')
  })

  it('picks low for a trivial message, and keeps picking after a chat went low', async () => {
    const pick = vi.fn(() => 'low' as const)
    serve({ pick })
    const base = { provider: 'claude', body: user('ок') }
    expect(await autoEffortMessageOptions({ ...base, options: { effort: 'high' } })).toEqual({
      effort: 'low'
    })
    // Why: the pick is saved as the chat's effort, so the next message arrives with low.
    serve()
    expect(await autoEffortMessageOptions({ ...base, options: { effort: 'low' } })).toEqual({
      effort: 'xhigh'
    })
    expect(pick).toHaveBeenCalledOnce()
  })

  it('never hands an effort to a model with no effort control, or one it does not offer', async () => {
    const base = { provider: 'claude', body: user('go') }
    const pick = serve()
    const none = await autoEffortMessageOptions({
      ...base,
      options: { model: 'haiku' },
      effortLevels: () => new Set<string>()
    })
    expect(none).toEqual({ model: 'haiku' })
    expect(pick).not.toHaveBeenCalled()
    expect(recentAutoEffortOutcomes()[0]?.result).toBe('no-effort-control')
    const partial = await autoEffortMessageOptions({
      ...base,
      options: { effort: 'low' },
      effortLevels: () => new Set(['low', 'medium', 'high'])
    })
    // Its highest level below the pick, not the effort of an older message.
    expect(partial).toEqual({ effort: 'high' })
  })

  it("reads a model's levels from the model list, and nothing from a list that does not name it", () => {
    const models = [
      { id: 'opus', label: 'Opus', isDefault: true, efforts: [{ value: 'high', label: 'High' }] },
      { id: 'haiku', label: 'Haiku', isDefault: false, efforts: [] }
    ]
    expect(modelEffortLevels(models, 'haiku')).toEqual(new Set())
    expect(modelEffortLevels(models, undefined)).toEqual(new Set(['high']))
    expect(modelEffortLevels(models, 'sonnet')).toBeNull()
  })

  it('leaves the options alone when off, not Claude, or hand-picked Max', async () => {
    const base = { provider: 'claude', body: user('go') }
    serve({ enabled: () => false })
    expect(await autoEffortMessageOptions({ ...base, options: { effort: 'high' } })).toEqual({
      effort: 'high'
    })
    const pick = serve()
    expect(
      await autoEffortMessageOptions({ ...base, provider: 'codex', options: { effort: 'high' } })
    ).toEqual({ effort: 'high' })
    expect(await autoEffortMessageOptions({ ...base, options: { effort: 'max' } })).toEqual({
      effort: 'max'
    })
    expect(pick).not.toHaveBeenCalled()
  })
})

describe('chat auto effort outcomes', () => {
  it('records the pick and a model without effort, newest first, for Settings', async () => {
    const base = { provider: 'claude', body: user('проверь'), options: {} }
    serve()
    await autoEffortMessageOptions({ ...base, effortLevels: () => new Set<string>() })
    await autoEffortMessageOptions(base)
    expect(recentAutoEffortOutcomes().slice(0, 2)).toMatchObject([
      { result: 'picked', effort: 'xhigh', message: 'проверь' },
      { result: 'no-effort-control', effort: null }
    ])
  })
})

describe('effort by rules', () => {
  it.each([
    ['спасибо!', 'low'],
    ['понял, спасибо', 'low'],
    ['ок', 'low'],
    ['да, отправь Ann', 'low'],
    // A go-ahead carries the plan it answers.
    ['да', 'high'],
    ['да, погнали', 'high'],
    ['давай тогда сделаем по плану', 'high'],
    ['давай вариант Б', 'high'],
    ['одобряю', 'high'],
    ['go', 'high'],
    ['выкатывай', 'high'],
    ['да, влей и проверь', 'high'],
    // A step of work, a request to write, and words that only start like a go-ahead.
    ['проверь, всё ли на месте', 'medium'],
    ['напиши миграцию для таблицы', 'medium'],
    ['давайте потом', 'medium'],
    ['так, стоп', 'medium'],
    ['не запускай деплой', 'medium'],
    ['да, не надо мержить', 'medium'],
    ['do not deploy', 'medium'],
    ['x'.repeat(264), 'medium'],
    ['x'.repeat(265), 'high'],
    [`да. ${'x'.repeat(400)}`, 'xhigh']
  ])('%s', (message, effort) => {
    expect(effortByRules(message)).toBe(effort)
  })
})
