// @vitest-environment happy-dom
// Custom build (hq-plus-draft-status, owner 01.12): a chat holding unsent words reads «draft» in Work.

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusDraftChip } from './hq-plus-draft-chip'
import {
  listNativeChatComposerDrafts,
  subscribeToNativeChatComposerDrafts,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  nativeChatComposerDraftWritesSettled,
  resetNativeChatComposerDraftPersistenceForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { hqPlusSessionDrafts } from './use-hq-plus-drafts'

vi.mock('../hq/HqChatAvatar', () => ({
  useHqChatTitle: (item: HqChatItem) => item.key
}))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: (item: HqChatItem) => ({
    chip:
      item.group === 'working'
        ? { label: 'working', tone: 'working' }
        : item.group === 'needs'
          ? { label: 'waits on you', tone: 'move' }
          : null,
    waitingFor: null,
    live: item.group === 'working',
    reply: null
  })
}))

import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'

const WORKING = { label: 'working', tone: 'working' }

describe('the draft chip', () => {
  it('a chat holding unsent words says «draft», whatever it is doing', () => {
    expect(hqPlusDraftChip(WORKING, 'add the logs too')).toEqual({
      label: 'draft',
      tone: 'draft',
      was: 'working'
    })
    expect(hqPlusDraftChip({ label: 'waits on you', tone: 'move' }, 'later')?.tone).toBe('draft')
    expect(hqPlusDraftChip(null, 'later')).toMatchObject({ tone: 'draft', was: 'Idle' })
  })

  it('an empty or blank input keeps the chat’s real state', () => {
    expect(hqPlusDraftChip(WORKING, null)).toBe(WORKING)
    expect(hqPlusDraftChip(WORKING, '')).toBe(WORKING)
    expect(hqPlusDraftChip(WORKING, '  \n\t ')).toBe(WORKING)
    expect(hqPlusDraftChip(null, ' ')).toBeNull()
  })
})

describe('a chat’s draft outlives its tab and a restart', () => {
  const scope = structuredAgentSessionDraftScopeKey('session-1')
  let storage: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>

  beforeEach(() => {
    clearNativeChatComposerDraftsForTests()
    storage = createMemoryNativeChatComposerDraftStorage()
    setNativeChatComposerDraftStorageForTests(storage)
  })
  afterEach(() => {
    clearNativeChatComposerDraftsForTests()
  })

  /** What a quit and a fresh start do to the draft memory: everything but storage is gone. */
  function restart(): void {
    clearDraftMemoryForTests()
    resetNativeChatComposerDraftPersistenceForTests()
    resetNativeChatComposerDraftLoadForTests()
  }

  it('typed words are saved by the conversation and come back after a restart, telling the list', async () => {
    await hydrateNativeChatComposerDrafts()
    updateNativeChatComposerDraft(scope, { text: 'ask about the logs' }, 'immediate')
    await nativeChatComposerDraftWritesSettled()
    expect(storage.drafts.get(scope)?.text).toBe('ask about the logs')

    restart()
    expect(hqPlusSessionDrafts().size).toBe(0)
    const told = vi.fn()
    const stop = subscribeToNativeChatComposerDrafts(told)
    await hydrateNativeChatComposerDrafts()
    stop()

    expect(told).toHaveBeenCalled()
    expect(hqPlusSessionDrafts().get('session-1')).toBe('ask about the logs')
  })

  it('typing and erasing tell the list at once; blank words are no draft; erased is gone from storage', async () => {
    await hydrateNativeChatComposerDrafts()
    const told = vi.fn()
    const stop = subscribeToNativeChatComposerDrafts(told)

    updateNativeChatComposerDraft(scope, { text: 'x' }, 'immediate')
    expect(told).toHaveBeenCalledTimes(1)
    expect(listNativeChatComposerDrafts().map((draft) => draft.scopeKey)).toEqual([scope])

    updateNativeChatComposerDraft(scope, { text: '   ' }, 'immediate')
    expect(told).toHaveBeenCalledTimes(2)
    expect(hqPlusSessionDrafts().size).toBe(0)

    updateNativeChatComposerDraft(scope, { text: '' }, 'immediate')
    await nativeChatComposerDraftWritesSettled()
    stop()
    expect(told).toHaveBeenCalledTimes(3)
    expect(storage.drafts.has(scope)).toBe(false)
  })
})

describe('Work rows with a draft', () => {
  afterEach(cleanup)

  const chat = (key: string, group: string): HqChatItem =>
    ({
      key,
      kind: 'chat',
      tab: { contentType: 'terminal' },
      group,
      projectName: 'acme',
      repoId: 'r1',
      sortAt: 0,
      placedAt: 0,
      card: null
    }) as unknown as HqChatItem

  const lead = chat('lead', 'quiet')
  const rows = [lead, chat('busy', 'working'), chat('noted', 'working'), chat('blank', 'needs')]
  const model = {
    needsYou: [],
    closedActiveToday: [
      { sessionId: 'closed-1', name: 'closed chat', project: null, lastActivityAt: 0 }
    ],
    runs: [
      {
        key: 'run',
        lead,
        leadSession: 'lead',
        hub: lead,
        rows: rows.map((item) => ({ item, depth: 0, children: 0 })),
        counts: { chats: 4, projects: 1, working: 2, needsYou: 1 }
      }
    ]
  } as unknown as HqPlusWorkModel

  const drafts = new Map([
    ['noted', 'ask about the logs'],
    ['blank', '   ']
  ])
  const actions: HqPlusWorkActions = {
    now: 0,
    picked: null,
    onOpen: vi.fn(),
    onOpenClosed: vi.fn(),
    slugOf: () => 'acme',
    colorOf: () => null,
    tileOf: () => ({ letters: 'AC', color: null }),
    colorOfProject: () => null,
    nameOf: () => null,
    waitOf: () => null,
    draftOf: (item) => drafts.get(item.key) ?? null,
    draftOfSession: (sessionId) => (sessionId === 'closed-1' ? 'reply tomorrow' : null)
  }

  for (const board of [false, true]) {
    it(`shows «draft» in place of the state, the real one kept${board ? ' (board)' : ''}`, () => {
      const { container } = render(<HqPlusWork model={model} actions={actions} board={board} />)
      const statusOf = (index: number) =>
        container.querySelectorAll('button.hqw-tr')[index]?.querySelector('.hqp-badge')
      expect(statusOf(1)?.textContent).toBe('working')
      expect(statusOf(2)?.textContent).toBe('draft')
      expect(statusOf(2)?.getAttribute('data-tone')).toBe('draft')
      expect(statusOf(2)?.getAttribute('title')).toBe('draft · was working\nask about the logs')
      // A blank input is no draft.
      expect(statusOf(3)?.textContent).toBe('waits on you')
      // The group's counts stay by the real state; the drafts are counted apart.
      expect(container.querySelector('.hqw-rs')?.textContent).toBe(
        '4 chats · 1 project · 2 working · 1 needs you · 1 draft'
      )
    })
  }

  it('a closed chat keeps its draft', () => {
    const { container } = render(<HqPlusWork model={model} actions={actions} />)
    fireEvent.click(container.querySelector('.hqw-closed-h') as HTMLElement)
    const badge = container.querySelector('.hqw-closed-row .hqp-badge')
    expect(badge?.textContent).toBe('draft')
    expect(badge?.getAttribute('title')).toBe('draft · was closed\nreply tomorrow')
  })
})
