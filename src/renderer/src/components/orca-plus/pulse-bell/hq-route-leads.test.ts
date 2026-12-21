import { describe, expect, it } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqRouteLeads } from './hq-route-leads'

function chat(sessionId: string, repoId: string, label: string, at: number): HqChatItem {
  return {
    key: `${repoId}:${sessionId}`,
    kind: 'chat',
    group: 'quiet',
    displayState: 'idle',
    agentType: 'claude',
    card: null,
    repoId,
    worktreeId: `${repoId}::wt`,
    projectName: repoId === 'hq' ? 'HQ' : repoId,
    worktreeName: 'main',
    hostKind: 'local',
    sortAt: at,
    placedAt: at,
    tab: { id: `tab-${sessionId}`, entityId: sessionId, label, createdAt: at } as never
  } as HqChatItem
}

const session = (sessionId: string, role: string, name: string) =>
  ({ sessionId, role, name, project: 'hq', workspace: 'room' }) as never

const repos = [
  { id: 'hq', displayName: 'HQ' },
  { id: 'brain', displayName: 'Brain' },
  { id: 'support', displayName: 'Acme Support' }
]
const slugs = new Map([
  ['brain', 'acme_brain'],
  ['support', 'acme_support']
])
const items = [
  chat('atlas', 'hq', 'LEAD · Atlas answers', 3),
  chat('ann', 'hq', 'LEAD · Ann tone', 2),
  chat('worker', 'hq', 'W · Atlas fix', 4)
]
const inputs = {
  items,
  repos,
  slugs,
  hqRepoId: 'hq',
  sessions: {
    sessions: [
      session('atlas', 'lead', 'LEAD · Atlas answers'),
      session('ann', 'sublead', 'SUB-LEAD · Ann tone'),
      session('worker', 'worker', 'W · Atlas fix')
    ]
  } as never,
  chatLinks: {
    links: [],
    continues: [],
    projectAliases: { acme_brain: ['atlas'], acme_support: ['ann'] }
  }
}

describe('hqRouteLeads', () => {
  it('offers leads of the project that live in HQ', () => {
    const brain = hqRouteLeads({ ...inputs, repoId: 'brain' })
    expect(brain.map((entry) => entry.sessionId)).toEqual(['atlas'])
    expect(brain[0].title).toBe('Atlas answers · lead · Brain · open in HQ')
    expect(brain[0].worktreeId).toBe('hq::wt')
    const support = hqRouteLeads({ ...inputs, repoId: 'support' })
    expect(support.map((entry) => entry.sessionId)).toEqual(['ann'])
    expect(support[0].title).toContain('sub-lead')
  })

  it('never offers a worker, even when its title names the project', () => {
    const all = ['brain', 'support', 'hq'].flatMap((repoId) => hqRouteLeads({ ...inputs, repoId }))
    expect(all.map((entry) => entry.sessionId)).not.toContain('worker')
  })

  it('does not cut the leads to eight', () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      chat(`lead-${index}`, 'brain', `LEAD · Job ${index}`, index)
    )
    expect(hqRouteLeads({ ...inputs, items: many, repoId: 'brain' })).toHaveLength(12)
  })
})
