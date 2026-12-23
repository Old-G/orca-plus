import { describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { decideHqChatCleanup } from './hq-session-cleanup'
import { hqSweepHeldLog } from './hq-sweep-held-log'

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = new Date(2026, 10, 28, 15, 0).getTime()

function chat(sessionId: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: `acme-api/${sessionId}`,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 3 * HOUR,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker',
    ...over
  }
}

// T17a: chats ending «Чат можно закрывать» stayed open with no trace of why.
describe('the sweep logs why a chat stays open (T17a)', () => {
  it('names the reason without changing what closes, one line per reason change', () => {
    const said = () => ({ text: 'Готово.\nЧат можно закрывать', at: T0 - 3 * HOUR })
    const sessions = [
      chat('free', { role: null }),
      chat('seen', { role: null, onScreen: true }),
      chat('read', { role: null, ownerAt: T0 - 10 * MIN }),
      chat('lead', { role: 'lead' }),
      chat('busy', { role: null, state: 'working' })
    ]
    const input = {
      sessions,
      onRow: new Set<string>(),
      launch: () => null,
      hasReport: () => true,
      lastSaid: said,
      planLeads: [{ file: 'p.md', current: ['lead'], was: [], text: '', openRows: true }],
      now: T0
    }
    const reasons = new Map<string, string>()
    const closed = decideHqChatCleanup({
      ...input,
      held: (id, _label, why) => why && reasons.set(id, why)
    })
    expect(closed).toEqual(decideHqChatCleanup(input))
    // He read it 10 min ago and wrote nothing after the closing line: it closes too (owner 22.12).
    expect(closed.map((action) => action.sessionId)).toEqual(['free', 'read'])
    expect([...reasons.keys()].sort()).toEqual(['lead', 'seen'])
    expect(reasons.get('seen')).toMatch(/^inSight/)
    expect(reasons.get('lead')).toBe('plan has open rows: p.md')

    const lines: string[] = []
    const log = hqSweepHeldLog(
      (line) => lines.push(line),
      () => T0
    )
    log('seen', 'acme-api/seen', 'inSight')
    log('seen', 'acme-api/seen', 'inSight')
    log('seen', 'acme-api/seen', 'ownerIn')
    log('seen', 'acme-api/seen', null)
    log('seen', 'acme-api/seen', 'ownerIn')
    const at = new Date(T0).toISOString()
    expect(lines).toEqual([
      `${at} seen acme-api/seen stays open: inSight\n`,
      `${at} seen acme-api/seen stays open: ownerIn\n`,
      `${at} seen acme-api/seen stays open: ownerIn\n`
    ])
  })
})
