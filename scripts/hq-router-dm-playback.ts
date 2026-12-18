import { hqFoldDmBursts } from '../src/shared/hq-dm-burst'
import { hqIntakeKey, readHqIntake } from '../src/shared/hq-slack-intake'
import { pollHqSlackIntake } from '../src/main/hq-today/hq-slack-intake'
import type { Observation, Reply } from './hq-router-dm-archive'
import type { ReplayWindow } from './hq-router-replay-window'

export async function playDm(
  input: Observation[],
  owner: Reply[],
  window: ReplayWindow,
  stepMs = 0
) {
  const unique = new Map<string, Observation>()
  for (const row of [...input].sort((a, b) => a.seen - b.seen)) {
    const key = hqIntakeKey(row.draft)
    if (
      row.seen >= window.from &&
      row.seen < window.to &&
      row.draft.at <= row.seen &&
      !unique.has(key)
    ) {
      unique.set(key, row)
    }
  }
  const rows = [...unique.values()]
  const channels = new Set(rows.map(({ draft }) => draft.channel))
  const replies = owner.filter(
    (r) => channels.has(r.channel) && r.seen >= window.from && r.seen < window.to && r.at <= r.seen
  )
  const usable = replies.filter((r) => r.root !== undefined && r.text?.trim())
  const ticks = new Set([...rows.map((r) => r.seen), ...usable.map((r) => r.seen)])
  if (stepMs && rows.length) {
    ticks.clear()
    for (let tick = rows[0].seen; tick < window.to; tick += stepMs) {
      ticks.add(tick)
    }
  }
  let raised = new Map<string, string | null>()
  const discussions = new Map<string, string>()
  const first = new Set<string>()
  const merged = new Set<string>()
  const disappeared = new Set<string>()
  const reopened = new Set<string>()
  const visible = new Map<string, Set<string>>()
  const overlapping = new Set<string>()
  const searched = new Set<string>()
  const delay: number[] = []
  for (const now of [...ticks].sort((a, b) => a - b)) {
    await pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [], complete: true }),
          mentioned: async (since) => {
            const drafts = rows
              .filter(({ draft, seen }) => seen <= now && draft.at >= since)
              .map(({ draft }) => ({
                ...draft,
                ownerReplies: usable
                  .filter((r) => r.seen <= now && r.at >= since && r.channel === draft.channel)
                  .flatMap(({ at, root, text }) => (root === undefined ? [] : [{ at, root, text }]))
              }))
            for (const draft of drafts) {
              searched.add(hqIntakeKey(draft))
            }
            const folded = hqFoldDmBursts(drafts)
            for (const { burst } of folded.dropped) {
              const head = hqIntakeKey(burst[0])
              for (const part of burst) {
                const key = hqIntakeKey(part)
                if (!discussions.has(key)) {
                  discussions.set(key, head)
                }
              }
            }
            return drafts.toReversed()
          }
        }),
      raised: () => raised,
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      sync: (_kind, items) => {
        const next = new Map<string, string | null>()
        const active = new Set<string>()
        for (const item of items) {
          const card = readHqIntake(item.refId ?? null)
          if (!card) {
            continue
          }
          const head = hqIntakeKey(card)
          if (!raised.has(head) && first.has(head)) {
            reopened.add(head)
          }
          first.add(head)
          next.set(head, item.refId ?? null)
          for (const ts of [card.ts, ...(card.more ?? [])]) {
            const key = hqIntakeKey({ channel: card.channel, ts })
            if (active.has(key)) {
              overlapping.add(key)
            }
            active.add(key)
            const source = unique.get(key)
            if (!source || source.seen > now) {
              throw new Error('Playback emitted an unseen message')
            }
            const cards = visible.get(key) ?? new Set<string>()
            if (!cards.size) {
              delay.push(now - source.seen)
            }
            cards.add(head)
            visible.set(key, cards)
            discussions.set(key, head)
            if (key !== head) {
              merged.add(key)
            }
          }
        }
        for (const key of raised.keys()) {
          if (!next.has(key)) {
            disappeared.add(key)
          }
        }
        raised = next
      },
      now: () => now
    })
  }
  // No archived disposition, later assignment or real delivery function is passed to the poller.
  const sent = rows.filter((row) => row.closure === 'sent')
  return {
    mode: 'approximation',
    polls: ticks.size,
    stepMs,
    incoming: rows.length,
    knownThread: rows.filter((row) => row.knownThread).length,
    unverifiedOwnerReplies: replies.length - usable.length,
    verifiedOwnerReplies: usable.length,
    outsideSearch: rows.length - searched.size,
    discussions: new Set(discussions.values()).size,
    mergedMessages: merged.size,
    firstCards: first.size,
    disappeared: disappeared.size,
    reopened: reopened.size,
    lastCards: raised.size,
    visibleMessages: visible.size,
    unseenMessages: rows.length - visible.size,
    simultaneouslyDuplicated: overlapping.size,
    messagesInMultipleCards: [...visible.values()].filter((heads) => heads.size > 1).length,
    maxWaitMs: delay.length ? Math.max(...delay) : null,
    archivedClosures: rows.filter((row) => row.closure).length,
    archivedSent: sent.length,
    archivedSentVisible: sent.length
      ? sent.filter(({ draft }) => visible.has(hqIntakeKey(draft))).length
      : null,
    replaySends: 0
  }
}
