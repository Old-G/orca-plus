import { describe, expect, it } from 'vitest'
import {
  isQuietBellItem,
  isQuietNotification,
  previewMayNeedOwner,
  turnNeedsOwner
} from './owner-attention-rule'

const base = { ownerNames: [] as string[], ownerOpened: false }

describe('owner attention rule', () => {
  it('is loud for NEEDS DECISION and BLOCKED in the tail', () => {
    expect(turnNeedsOwner('Done part 1.\nNEEDS DECISION: pick A or B', base)).toBe(true)
    expect(turnNeedsOwner('BLOCKED: no access\nНе закрывай: жду ключ', base)).toBe(true)
  })

  it('is loud for NEEDS DECISION anywhere in the message', () => {
    expect(turnNeedsOwner('NEEDS DECISION: A or B\nl1\nl2\nl3\nl4', base)).toBe(true)
  })

  it('matches owner names as word stems and generic words in their forms', () => {
    const named = { ...base, ownerNames: ['Ann'] }
    expect(turnNeedsOwner('x\nНе закрывай: жду ответа Анны Ann', named)).toBe(true)
    expect(turnNeedsOwner('x\nНе закрывай: жду Annу', named)).toBe(true)
    expect(turnNeedsOwner('x\nНе закрывай: жду от вас решения', base)).toBe(true)
    expect(turnNeedsOwner('x\nНе закрывай: жду Joanna', named)).toBe(false)
  })

  it('reads a question through closing marks and a plan line', () => {
    expect(turnNeedsOwner('Ship it? »\nДальше по плану: merge', base)).toBe(true)
    expect(turnNeedsOwner('Ship it?)', base)).toBe(true)
  })

  it('is loud when the closing question ends with ?', () => {
    expect(turnNeedsOwner('Ready.\nShip it now?\n\nНе закрывай: жду CI', base)).toBe(true)
  })

  it('is quiet when it waits for a lead, a worker or CI', () => {
    expect(turnNeedsOwner('TURN REPORT\nНе закрывай: жду лида', base)).toBe(false)
    expect(turnNeedsOwner('Pushed.\nНе закрывай: жду воркера и CI', base)).toBe(false)
  })

  it('is loud when the keep-open line names the owner, by word or by setting', () => {
    expect(turnNeedsOwner('Pushed.\nНе закрывай: жду твоего ответа', base)).toBe(true)
    expect(turnNeedsOwner('Pushed.\nНе закрывай: жду Ann', base)).toBe(false)
    expect(turnNeedsOwner('Pushed.\nНе закрывай: жду Ann', { ...base, ownerNames: ['Ann'] })).toBe(
      true
    )
  })

  it('is loud for «Чат можно закрывать» only in an owner-opened chat', () => {
    const message = 'Merged and checked.\nЧат можно закрывать'
    expect(turnNeedsOwner(message, base)).toBe(false)
    expect(turnNeedsOwner(message, { ...base, ownerOpened: true })).toBe(true)
  })

  it('keeps needs-input alerts loud, and silences bells and plain finished turns', () => {
    expect(isQuietNotification({ source: 'terminal-bell' }, base)).toBe(true)
    expect(
      isQuietNotification({ source: 'agent-task-complete', agentState: 'waiting' }, base)
    ).toBe(false)
    expect(
      isQuietNotification(
        { source: 'agent-task-complete', agentState: 'done', agentLastAssistantMessage: 'ok' },
        base
      )
    ).toBe(true)
  })
})

describe('reply previews', () => {
  it('prove a quiet turn only when whole and free of anything that could need the owner', () => {
    expect(previewMayNeedOwner('Pushed. Не закрывай: жду CI', 200, base)).toBe(true)
    expect(previewMayNeedOwner('Ship it? Чат можно закрывать', 200, base)).toBe(true)
    expect(previewMayNeedOwner(`${'x'.repeat(199)} `, 200, base)).toBe(true)
    expect(previewMayNeedOwner('x'.repeat(199), 200, base)).toBe(true)
    expect(previewMayNeedOwner(undefined, 200, base)).toBe(true)
    expect(previewMayNeedOwner('Pushed. Чат можно закрывать', 200, base)).toBe(false)
    expect(
      previewMayNeedOwner('Pushed. Чат можно закрывать', 200, { ...base, ownerOpened: true })
    ).toBe(true)
  })
})

describe('quiet bell items', () => {
  const finished = (full: string, paneKey = 'structured-agent-session-s1') => ({
    kind: 'agent-finished',
    refId: JSON.stringify({ paneKey, full })
  })
  const ctx = { ownerNames: [], isAgentOpenedChat: (id: string) => id === 's1' }

  it('keeps reports and quiet finished turns off the phone, loud ones and other cards on it', () => {
    expect(isQuietBellItem({ kind: 'hq-report', refId: 'daily/x.md' }, ctx)).toBe(true)
    expect(isQuietBellItem(finished('Pushed. Чат можно закрывать'), ctx)).toBe(true)
    expect(isQuietBellItem(finished('Pushed.\nЧат можно закрывать', 'pane:t1'), ctx)).toBe(false)
    expect(isQuietBellItem(finished(`Pushed. ${'x'.repeat(200)}`), ctx)).toBe(false)
    expect(isQuietBellItem(finished('Pushed.\nНе закрывай: жду CI', 'pane:t1'), ctx)).toBe(true)
    expect(isQuietBellItem(finished('Влить?'), ctx)).toBe(false)
    expect(isQuietBellItem({ kind: 'outgoing-approval', refId: null }, ctx)).toBe(false)
  })
})
