// @vitest-environment happy-dom
// Custom build (P8): a thread's field closed mid-send must not lose what is written after it opens again.
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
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
