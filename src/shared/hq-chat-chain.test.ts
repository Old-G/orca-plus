import { expect, it } from 'vitest'
import { hqSameChainAddress } from './hq-chat-chain'
import { hqUniqueAddress } from './hq-chat-role'

const threads = new Set(['acme/w-t3', 'acme/w-dev-100'])
const sameChain = (child: string, parent: string) =>
  hqSameChainAddress(child, parent, (address) => threads.has(address))

it('takes the address a taken thread really gets for the next chat of its chain', () => {
  const next = hqUniqueAddress('acme/w-dev-100', (address) => threads.has(address))
  expect(sameChain(next, 'acme/w-dev-100')).toBe(true)
})

it.each([
  ['acme/w-t3-2', 'acme/w-t3', true],
  ['acme/w-t3-10', 'acme/w-t3-9', true],
  ['acme/w-t3-2', 'acme/w-t3-3', false],
  ['acme/w-t3', 'acme/w-t3-2', false],
  ['acme/w-t3', 'acme/w-t3', false],
  ['acme/w-dev-101', 'acme/w-dev-100', false],
  ['acme/w-t3-1', 'acme/w-t3', false],
  ['acme/w-t3-check', 'acme/w-t3', false],
  ['beta/w-t3-3', 'acme/w-t3-2', false]
])('%s after %s: %s', (child, parent, same) => {
  expect(sameChain(child, parent)).toBe(same)
})
