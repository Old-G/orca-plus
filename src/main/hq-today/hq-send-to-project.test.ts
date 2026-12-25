import { expect, it } from 'vitest'
import { card, project, registerRouterWorld, world } from './hq-router-test-world'

registerRouterWorld()

it('two messages in a row to a project without a lead open one chat, its tab not saved yet', async () => {
  const w = world()
  w.state.tabSaved = false
  const deps = w.deps()
  const first = await deps.start(null, 'Check', card(project()))
  const second = await deps.start(null, 'Check', card({ ...project(), ts: '2.001' }))
  expect(first).toMatchObject({ sessionId: 'chat-0' })
  expect(second).toMatchObject({ sessionId: 'chat-0' })
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  // The window has saved it since: still the same one lead, not counted twice.
  w.tabs.push({ id: 'chat-0', entityId: 'chat-0', contentType: 'agent-session' })
  await deps.start(null, 'Check', card({ ...project(), ts: '3.001' }))
  expect(w.launched).toEqual(['chat-0'])
})

it('a new lead closed before its tab was saved gets nothing more', async () => {
  const w = world()
  w.state.tabSaved = false
  const deps = w.deps()
  await deps.start(null, 'Check', card(project()))
  w.hostTabs.delete('chat-0')
  await deps.start(null, 'Check', card({ ...project(), ts: '2.001' }))
  expect(w.submitted).toEqual(['chat-0', 'chat-1'])
})
