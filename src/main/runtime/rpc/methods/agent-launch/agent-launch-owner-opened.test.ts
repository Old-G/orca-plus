// Custom build (P9): only the owner's own device may mark a chat as his; an agent or a teammate must not.
import { expect, it } from 'vitest'
import { noteOwnerOpenedByDevice } from './agent-launch-owner-opened'

it('marks a chat started with its text from his phone, and nobody else', () => {
  const marked = (caller: object | undefined, claim: string | null, prompt: object | null = {}) => {
    const opened: unknown[] = []
    const runtime = {
      parts: {
        bots: { getConnectorCloud: () => ({ signedInAccount: () => 'ann' }) },
        host: { pairedDeviceAccount: () => (claim ? { id: claim } : null) }
      },
      pulseChatEvents: () => ({ opened: (id: string, his: boolean) => opened.push([id, his]) })
    }
    noteOwnerOpenedByDevice(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only these.
      { caller, clientKind: 'mobile', runtime } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only these.
      { outcome: { kind: 'structured', sessionId: 'chat' }, prompt } as never
    )
    return opened
  }
  const phone = { kind: 'paired-device', deviceId: 'phone' }
  expect(marked(phone, 'ann')).toEqual([['chat', true]])
  expect(marked(phone, null)).toEqual([['chat', true]])
  expect(marked(phone, 'bob')).toEqual([])
  expect(marked({ ...phone, agent: true }, 'ann')).toEqual([])
  expect(marked({ kind: 'local-cli' }, 'ann')).toEqual([])
  expect(marked(undefined, null)).toEqual([])
  expect(marked(phone, 'ann', null)).toEqual([])
})
