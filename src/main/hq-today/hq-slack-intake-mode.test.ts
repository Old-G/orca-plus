import { afterEach, expect, it } from 'vitest'
import type { HqRouterModeSettings } from '../../shared/hq-router-mode'
import { hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { bindHqRouterMode } from './hq-router-mode'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const NOW = Date.UTC(2026, 9, 21, 18)

const draft = (ts: string, who: string): HqIntakeDraft => ({
  channel: `D${who}`,
  ts,
  threadTs: null,
  author: 'Ann',
  authorSlackId: `U${who}`,
  venue: 'dm',
  text: 'Can you check the label?',
  links: [],
  files: [],
  permalink: null,
  at: Math.round(Number(ts) * 1000)
})

async function poll(
  drafts: HqIntakeDraft[],
  raised = new Map<string, string | null>()
): Promise<PulseBellInput[]> {
  let items: PulseBellInput[] = []
  await pollHqSlackIntake({
    read: async (run) =>
      run({ marked: async () => ({ drafts, complete: true }), mentioned: async () => [] }),
    raised: () => raised,
    guess: async () => ({ repoId: 'r1', project: 'store', summary: 'Label' }),
    sync: (_kind, next) => {
      items = [...next]
    },
    now: () => NOW
  })
  return items
}

const byHand = (items: PulseBellInput[]): Record<string, boolean> =>
  Object.fromEntries(
    items.map((item) => {
      const card = readHqIntake(item.refId ?? null)
      return [card?.ts, card?.byHand === true]
    })
  )

afterEach(() => bindHqRouterMode(null))

it('a card that came in Manual stays by hand after a return to Auto, a new one does not', async () => {
  let mode: HqRouterModeSettings = { hqRouterMode: 'manual', hqRouterModeAt: 1 }
  bindHqRouterMode(() => mode)
  const old = draft('1792600000.000100', '1')
  const first = await poll([old])
  expect(byHand(first)).toEqual({ [old.ts]: true })

  mode = { hqRouterMode: 'auto', hqRouterModeAt: 2 }
  const fresh = draft('1792600300.000100', '2')
  const next = await poll([old, fresh], new Map([[hqIntakeKey(old), first[0].refId ?? null]]))
  expect(byHand(next)).toEqual({ [old.ts]: true, [fresh.ts]: false })
})
