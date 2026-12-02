import { describe, expect, it, vi } from 'vitest'
import type { HqFeedItem } from '../../shared/hq-feed'
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import { writeHqFeedPosts } from './hq-feed-posts'
import {
  hqChatHeadingName,
  hqMechanicalFeedPost,
  leanChatNameParams,
  shouldRetryChatNameInFull
} from './hq-limits-lean'

describe('chat name from a heading', () => {
  it('takes the first line when it is a heading of at most 60 characters', () => {
    expect(hqChatHeadingName('W · T3 фон дешевле\nОстальной бриф')).toBe('W · T3 фон дешевле')
    expect(hqChatHeadingName('LEAD · Acme: кнопка и лента')).toBe('LEAD · Acme: кнопка и лента')
    expect(hqChatHeadingName('SUB-LEAD · Bob: часть 2')).toBe('SUB-LEAD · Bob: часть 2')
    expect(hqChatHeadingName('REVIEW · MR 12')).toBe('REVIEW · MR 12')
    expect(hqChatHeadingName('\n\nW · T1 кнопка')).toBe('W · T1 кнопка')
  })

  it('cuts the «От лида (…)» tail even from a short line', () => {
    expect(hqChatHeadingName('W · T3 refund cap. От лида (LEAD · Refunds).')).toBe(
      'W · T3 refund cap'
    )
    expect(hqChatHeadingName('W · Fix Lead: x')).toBe('W · Fix Lead: x')
  })

  it('cuts a worker heading before «От лида (…)»', () => {
    expect(
      hqChatHeadingName(
        'W · T3 фон дешевле: имя чата и что сделано. От лида (LEAD · Acme; chat/x).'
      )
    ).toBe('W · T3 фон дешевле: имя чата и что сделано')
  })

  it('leaves everything else to the model', () => {
    expect(hqChatHeadingName('Почини кнопку Approve')).toBeNull()
    expect(hqChatHeadingName('W ·')).toBeNull()
    expect(hqChatHeadingName('Hello W · there')).toBeNull()
    expect(hqChatHeadingName(`W · ${'длинный '.repeat(12)}`)).toBeNull()
    expect(hqChatHeadingName('')).toBeNull()
  })
})

describe('lean chat naming', () => {
  it('retries in full only when the lean launch was refused for a flag', () => {
    const base = { agentId: 'claude' as const, model: 'm', usesOrcaDefaultModel: true }
    const lean = leanChatNameParams(base)
    const refused = { exitCode: 2, stderr: 'error: unknown option --no-chrome', stdout: '' }
    expect(shouldRetryChatNameInFull(lean, base, refused as never)).toBe(true)
    expect(shouldRetryChatNameInFull(base, base, refused as never)).toBe(false)
    expect(shouldRetryChatNameInFull(lean, base, { ...refused, stderr: 'limit' } as never)).toBe(
      false
    )
  })

  const params = (extra: Partial<ResolvedSourceControlAiGenerationParams>) => ({
    agentId: 'claude' as const,
    model: 'claude-sonnet-5-5',
    usesOrcaDefaultModel: true,
    ...extra
  })

  it('runs Haiku lean for a Claude chat the owner set nothing for', () => {
    const lean = leanChatNameParams(params({ thinkingLevel: 'low' }))
    expect(lean.model).toBe('haiku')
    expect(lean.thinkingLevel).toBeUndefined()
    expect(lean.agentArgs).toContain('--no-chrome')
  })

  it('keeps what the owner chose: a model, arguments, another agent', () => {
    const picked = params({ usesOrcaDefaultModel: undefined })
    expect(leanChatNameParams(picked)).toBe(picked)
    const args = params({ agentArgs: '--foo' })
    expect(leanChatNameParams(args)).toBe(args)
    const codex = params({ agentId: 'codex' })
    expect(leanChatNameParams(codex)).toBe(codex)
  })
})

const item = (over: Partial<HqFeedItem>): HqFeedItem => ({
  id: 'x',
  source: 'orca',
  kind: 'session',
  at: 1,
  title: 'Chat',
  body: null,
  url: null,
  project: 'acme',
  person: 'Ann',
  ...over
})

describe('feed posts without a model', () => {
  it('a session post is the first line of the report', () => {
    expect(
      hqMechanicalFeedPost(
        item({ body: '\n## **Готово:** кнопка HQ добавлена\nДальше тесты' }),
        200
      )
    ).toBe('Готово: кнопка HQ добавлена')
    expect(hqMechanicalFeedPost(item({ body: '   ' }), 200)).toBe('Chat')
  })

  it('a commit post drops the type prefix', () => {
    expect(
      hqMechanicalFeedPost(item({ kind: 'commit', title: 'custom(gate): skip tmp' }), 200)
    ).toBe('skip tmp')
    expect(hqMechanicalFeedPost(item({ kind: 'commit', title: 'Router: no repeat' }), 200)).toBe(
      'Router: no repeat'
    )
  })

  it('a sent post says to whom and where', () => {
    expect(
      hqMechanicalFeedPost(
        item({ kind: 'sent', title: 'Slack → Bob', body: 'Готов MR\nвторая' }),
        200
      )
    ).toBe('Отправлено Bob (Slack): Готов MR')
    expect(hqMechanicalFeedPost(item({ kind: 'sent', title: 'Slack', body: null }), 200)).toBe(
      'Отправлено'
    )
  })

  it('keeps numbers and underscores, cuts without splitting an emoji', () => {
    expect(hqMechanicalFeedPost(item({ body: '42 cases passed for run_tests' }), 200)).toBe(
      '42 cases passed for run_tests'
    )
    const post = hqMechanicalFeedPost(item({ body: `${'a'.repeat(48)}😀tail` }), 50)
    expect(post).toBe(`${'a'.repeat(48)}…`)
  })

  it('skips rules and fences, and keeps a whole destination with an arrow', () => {
    expect(hqMechanicalFeedPost(item({ body: '---\n```ts\nDone it' }), 200)).toBe('Done it')
    expect(
      hqMechanicalFeedPost(
        item({ kind: 'sent', title: 'ClickUp \u2192 Migrate v1 \u2192 v2', body: 'Ok' }),
        200
      )
    ).toBe(
      '\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e Migrate v1 \u2192 v2 (ClickUp): Ok'
    )
  })

  it('is cut to the limit', () => {
    expect(hqMechanicalFeedPost(item({ body: 'а'.repeat(300) }), 50)).toHaveLength(50)
  })

  it('writeHqFeedPosts saves them and never calls the model unless the setting is on', async () => {
    const saved: Map<string, string>[] = []
    const generate = vi.fn()
    const written = await writeHqFeedPosts({
      pending: () => [item({ id: 's1', body: 'Сделано A\nдеталь' })],
      save: (posts) => saved.push(new Map(posts)),
      generate,
      byModel: () => false
    })
    expect(written).toBe(1)
    expect(generate).not.toHaveBeenCalled()
    expect([...saved[0]]).toEqual([['s1', 'Сделано A']])
  })
})
