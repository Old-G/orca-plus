import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

import { hqChatRolesOf } from './hq-chat-roles-ipc'

describe('hqChatRolesOf (hq-lead-always-shown)', () => {
  it('returns the recorded roles only, skipping odd ids and a store that throws', () => {
    const roleOf = (sessionId: string) => {
      if (sessionId === 'broken') {
        throw new Error('db')
      }
      return sessionId === 'lead' ? 'lead' : sessionId === 'w' ? 'worker' : null
    }
    expect(hqChatRolesOf(roleOf, ['lead', 'w', 'none', 'broken', 7])).toEqual({
      lead: 'lead',
      w: 'worker'
    })
    expect(hqChatRolesOf(roleOf, 'lead')).toEqual({})
  })
})
