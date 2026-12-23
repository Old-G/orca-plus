import { expect, it } from 'vitest'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import { card, registerRouterWorld, poll, project, world } from './hq-router-test-world'

registerRouterWorld()

function heldLead() {
  const w = world()
  w.openLead('lead')
  w.state.leadMode = 'full-access'
  return w
}

it('a lead outside Auto mode gets nothing: one HQ chat sorts its messages and is told to leave it alone', async () => {
  const w = heldLead()
  const first = card(project())
  const deps = w.deps()
  const cards = new Map([[hqIntakeKey(first), first]])
  const log = await poll(deps, cards)
  expect(log).toEqual(['no chat → sent to hq chat-0 (lead-permission)'])
  expect(w.submitted).toEqual(['chat-0'])
  expect(w.prompts[0]).toContain('never hand it')
  expect(w.prompts[0]).toContain('"lead"')
  expect(cards.get(hqIntakeKey(first))).toMatchObject({
    sent: { chat: 'chat-0' },
    noChat: { pick: 'hq' }
  })
  expect(cards.get(hqIntakeKey(first))?.noChat?.stop).toBeUndefined()

  // The next poll starts nothing, and the author's next message joins the same chat with the same ban.
  w.openHq('chat-0')
  const second = card({ ...project(), ts: '1.002' })
  cards.set(hqIntakeKey(second), second)
  await poll(deps, cards, [hqIntakeKey(first)])
  await poll(deps, cards, [...cards.keys()])
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  expect(w.prompts[1]).toContain('never hand it')
  expect(w.prompts[1]).toContain('"lead"')
})

it('the ban names every held lead when a second one opens beside the first', async () => {
  const w = heldLead()
  const first = card(project())
  const deps = w.deps()
  const cards = new Map([[hqIntakeKey(first), first]])
  await poll(deps, cards)
  w.openHq('chat-0')
  w.openLead('lead-2')
  const second = card({ ...project(), ts: '1.002' })
  cards.set(hqIntakeKey(second), second)
  await poll(deps, cards, [hqIntakeKey(first)])
  await poll(deps, cards, [...cards.keys()])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  expect(w.prompts[1]).toContain('is chat "lead". It is not in Auto mode')
  expect(w.prompts[1]).toContain('is chat "lead-2". It is not in Auto mode')
})

it('a lead in Auto mode still gets the message itself, with no ban in any prompt', async () => {
  const w = world()
  w.openLead('lead')
  const input: HqIntake = card(project())
  await poll(w.deps(), new Map([[hqIntakeKey(input), input]]))
  expect(w.submitted).toEqual(['lead'])
  expect(w.prompts[0]).not.toContain('never hand it')
})

it.each([
  ['the HQ review is off', (w: ReturnType<typeof world>) => (w.settings.hqFeedMode = 'classic')],
  ['the room is not verified', (w: ReturnType<typeof world>) => (w.state.scope = null)],
  ['the owner handled it', (w: ReturnType<typeof world>) => w.up(card(project()), Date.now())]
])('HQ does not take a held message when %s', async (_name, set) => {
  const w = heldLead()
  const deps = w.deps()
  set(w)
  const input = card(project())
  const cards = new Map([[hqIntakeKey(input), input]])
  await poll(deps, cards)
  expect(w.submitted).toEqual([])
  expect(cards.get(hqIntakeKey(input))?.sent).toBeUndefined()
})
