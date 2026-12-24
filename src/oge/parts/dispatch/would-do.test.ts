import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { worksPart } from '../works/part'
import { WorksFixture } from '../works/works-fixture'
import { dispatchPart } from './part'
import { wouldDo } from './would-do'

const MINUTE = 60_000

test('the dispatcher only says what it would do', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oge-dispatch-'))
  const parts = [worksPart, dispatchPart]
  const own = new OgeStore(':memory:', parts)
  try {
    mkdirSync(join(dir, 'runs'))
    const live = new WorksFixture(join(dir, 'pulse.db'))
    const recent = Date.now()
    Array.from({ length: 9 }, (_, i) => live.chat(`busy${i}`, { at: recent - 1000 + i }))
    live.db.exec("UPDATE sessions SET state = 'working'")
    live.chat('silent', { at: recent - 40 * MINUTE })
    live.db.exec("UPDATE sessions SET state = 'working' WHERE session_id = 'silent'")
    live.chat('rests', { at: recent - 10 * MINUTE, launchedBy: 'busy1', role: 'worker' })
    live.chat('deep', { at: recent - 10 * MINUTE, launchedBy: 'rests' })
    live.chat('forgotten', { at: recent - 48 * 60 * MINUTE })
    live.chat('lead2', { at: recent - 1000, role: 'lead', continues: 'forgotten' })
    live.db.close()
    const passed = await runPass({
      store: own,
      pulseDb: join(dir, 'pulse.db'),
      runsDir: join(dir, 'runs'),
      parts
    })
    expect(passed.errors).toEqual({})
    const tx = own.as('test')
    const events = tx.all('SELECT COUNT(*) AS n FROM event')[0]!.n
    const would = wouldDo(tx)
    const ids = (chats: { id: string }[]): string[] => chats.map(({ id }) => id)
    expect(ids(would.queue)).toEqual(['busy8'])
    expect(ids(would.check)).toEqual(['s1', 'silent'])
    expect(ids(would.sleep).sort()).toEqual(['deep', 'rests'])
    expect(ids(would.tooDeep)).toEqual(['deep'])
    expect([would.old, would.leadHandoffs]).toEqual([1, 1])
    expect(tx.all('SELECT COUNT(*) AS n FROM event')[0]!.n).toBe(events)
    expect(tx.all('SELECT * FROM dispatch_task')).toEqual([])
  } finally {
    own.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
