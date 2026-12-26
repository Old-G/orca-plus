// @vitest-environment happy-dom
// Custom build (P8): a thread's field closed mid-send must not lose what is written after it opens again.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { useHqPlusThreadDraft } from './use-hq-plus-thread-draft'

it('a field reopened mid-send stays locked until the send settles, then is empty', async () => {
  let settle: (result: { ok: boolean }) => void = () => {}
  const first = renderHook(() => useHqPlusThreadDraft('thread:a'))
  act(() => first.result.current.setText('old words'))
  let sending: Promise<unknown> = Promise.resolve()
  act(() => {
    sending = first.result.current.send(() => new Promise((resolve) => (settle = resolve)))
  })
  first.unmount()

  const again = renderHook(() => useHqPlusThreadDraft('thread:a'))
  const other = renderHook(() => useHqPlusThreadDraft('thread:b'))
  expect(again.result.current).toMatchObject({ text: 'old words', busy: true })
  expect(other.result.current).toMatchObject({ text: '', busy: false })

  await act(async () => {
    settle({ ok: true })
    await sending
  })
  expect(again.result.current).toMatchObject({ text: '', busy: false })
  act(() => again.result.current.setText('new words'))
  expect(again.result.current.text).toBe('new words')
})

it('a failed send unlocks the field and keeps its words', async () => {
  const hook = renderHook(() => useHqPlusThreadDraft('thread:c'))
  act(() => hook.result.current.setText('words'))
  await act(async () => void (await hook.result.current.send(async () => ({ ok: false }))))
  expect(hook.result.current).toMatchObject({ text: 'words', busy: false })
})

it('an open field keeps its words when a handoff changes the session under it', () => {
  const hook = renderHook(({ key }) => useHqPlusThreadDraft(key), {
    initialProps: { key: 'card:session-1' }
  })
  act(() => hook.result.current.setText('half a reply'))
  hook.rerender({ key: 'card:session-2' })
  expect(hook.result.current.text).toBe('half a reply')
})

it('a handoff mid-send neither sends the words twice nor leaves them behind', async () => {
  let settle: (result: { ok: boolean }) => void = () => {}
  const hook = renderHook(({ key }) => useHqPlusThreadDraft(key), {
    initialProps: { key: 'card:session-3' }
  })
  act(() => hook.result.current.setText('a reply'))
  let sending: Promise<unknown> = Promise.resolve()
  act(() => {
    sending = hook.result.current.send(() => new Promise((resolve) => (settle = resolve)))
  })
  hook.rerender({ key: 'card:session-4' })
  expect(hook.result.current).toMatchObject({ text: 'a reply', busy: true })
  expect(await hook.result.current.send(async () => ({ ok: true }))).toBeNull()

  await act(async () => {
    settle({ ok: true })
    await sending
  })
  expect(hook.result.current).toMatchObject({ text: '', busy: false })
})

// Custom build (DQ1): an unsent «yes» must never become the answer to a question asked after it.
describe('the question changes under an unsent answer', () => {
  const question = (id: string, entry: Partial<NonNullable<HqPlusCard['entry']>> = {}) =>
    ({
      kind: 'card',
      type: 'move',
      open: true,
      id,
      inbox: null,
      entry: { id, ...entry }
    }) as HqPlusCard
  const field = (key: string, first: HqPlusCard | null) =>
    renderHook(({ asked }) => useHqPlusThreadDraft(key, asked), { initialProps: { asked: first } })
  const sendOf = async (hook: ReturnType<typeof field>): Promise<unknown[][]> => {
    const deliver = vi.fn(async (_text: string) => ({ ok: true }))
    await act(async () => void (await hook.result.current.send(deliver)))
    return deliver.mock.calls
  }

  it.each([
    ['another question', question('e-1'), question('e-2')],
    ['a first question', null, question('e-2')],
    ['no question any more', question('e-1'), null]
  ])(
    '%s: nothing is sent until the owner says so, and typing on does not say it',
    async (name, from, to) => {
      const hook = field(`moved:${name}`, from)
      act(() => hook.result.current.setText('yes'))
      expect(hook.result.current.moved).toBe(false)
      hook.rerender({ asked: to })
      act(() => hook.result.current.setText('yes, go'))
      expect(hook.result.current).toMatchObject({ text: 'yes, go', moved: true })
      expect(await sendOf(hook)).toEqual([])
      expect(hook.result.current.text).toBe('yes, go')

      act(() => hook.result.current.adopt())
      expect(hook.result.current.moved).toBe(false)
      expect(await sendOf(hook)).toEqual([['yes, go']])
      expect(hook.result.current).toMatchObject({ text: '', moved: false })
    }
  )

  it('a field opened again under another question holds the words too', async () => {
    const first = field('reopened', question('e-1'))
    act(() => first.result.current.setText('yes'))
    first.unmount()
    const again = field('reopened', question('e-2'))
    expect(again.result.current).toMatchObject({ text: 'yes', moved: true })
    expect(await sendOf(again)).toEqual([])
  })

  it('emptied and written anew, the words are for the question on view', async () => {
    const hook = field('anew', question('e-1'))
    act(() => hook.result.current.setText('yes'))
    hook.rerender({ asked: question('e-2') })
    act(() => hook.result.current.setText(''))
    act(() => hook.result.current.setText('no'))
    expect(await sendOf(hook)).toEqual([['no']])
  })

  it('two handoffs carry one question, and its answer goes', async () => {
    const hook = field('handoffs', question('e-1'))
    act(() => hook.result.current.setText('yes'))
    hook.rerender({ asked: question('e-2', { source: 'handoff', replyTo: 'e-1' }) })
    hook.rerender({ asked: question('e-3', { source: 'handoff', replyTo: 'e-2' }) })
    expect(await sendOf(hook)).toEqual([['yes']])
  })

  it('a new question that replies to the old one is still another question', () => {
    const hook = field('replies', question('e-1'))
    act(() => hook.result.current.setText('yes'))
    hook.rerender({ asked: question('e-2', { source: 'chat-report', replyTo: 'e-1' }) })
    expect(hook.result.current.moved).toBe(true)
  })

  it('a bell item that gets its journal row is the same question', () => {
    const bell = { ...question('inbox:i-1'), entry: null, inbox: { id: 'i-1' } } as HqPlusCard
    const hook = field('bell', bell)
    act(() => hook.result.current.setText('yes'))
    hook.rerender({ asked: question('e-1', { refKind: 'inbox', refId: 'i-1' }) })
    expect(hook.result.current.moved).toBe(false)
  })

  it('a send that fails after the question changed keeps the words and holds them', async () => {
    const hook = field('mid-send', question('e-1'))
    act(() => hook.result.current.setText('yes'))
    let settle: (result: { ok: boolean }) => void = () => {}
    let sending: Promise<unknown> = Promise.resolve()
    act(() => {
      sending = hook.result.current.send(() => new Promise((resolve) => (settle = resolve)))
    })
    hook.rerender({ asked: question('e-2') })
    expect(hook.result.current).toMatchObject({ busy: true, moved: false })
    await act(async () => {
      settle({ ok: false })
      await sending
    })
    expect(hook.result.current).toMatchObject({ text: 'yes', busy: false, moved: true })
    expect(await sendOf(hook)).toEqual([])
  })
})
