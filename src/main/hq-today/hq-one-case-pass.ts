// Custom build (hq-one-case): the second look at a person's DM messages before their card is up. A message
// about a matter already waiting joins that card; a remark of the owner's own conversation gets none.
import { hqDmParts, hqJoinDm, type HqDmTalkLine } from '../../shared/hq-dm-burst-parts'
import { hqIsDirectDm } from '../../shared/hq-dm-burst'
import type { HqCaseAsk, HqCaseVerdict } from '../../shared/hq-one-case'
import { hqCaseLineAbove, hqCaseMayBeTalk } from '../../shared/hq-one-case'
import {
  HQ_INTAKE_TEXT_MAX,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { HqDmTalkStore } from './hq-dm-owner-talk-store'
import { hqRouterNoteOnce } from './hq-router-quiet-note'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import { hqDirectVersion, type hqReadRequests } from './hq-slack-request-cards'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** The verdicts by message id; null when no model answered. */
export type HqCaseModel = (ask: HqCaseAsk) => Promise<ReadonlyMap<string, HqCaseVerdict> | null>

type Verdict = { version: string; at: number; talk: boolean }

export type HqCaseInput = {
  mentioned: HqIntakeDraft[]
  /** Messages held while the owner may still answer himself. */
  waiting: HqIntakeDraft[]
  absorbed: ReadonlySet<string>
  raised: ReadonlyMap<string, string | null>
  handled: ReadonlySet<string>
  talks: ReadonlyMap<string, readonly HqDmTalkLine[]>
  /** Messages under the owner's 👾: each goes its own way, so no line joins one. */
  marked: ReadonlySet<string>
}

export type HqCaseDeps = {
  model: HqCaseModel
  store: HqDmTalkStore
  note: (draft: HqIntakeDraft, outcome: string) => void
  now: () => number
}

const lane = (draft: HqIntakeDraft): string => `${draft.channel}|${draft.authorSlackId}`

/** The person's cards that can still take a line: up, sent nowhere, not being sent. */
function openCards({
  raised,
  handled,
  absorbed,
  mentioned,
  marked
}: HqCaseInput): Map<string, HqIntake> {
  const now = new Set(mentioned.map((draft) => hqIntakeKey(draft)))
  const open = new Map<string, HqIntake>()
  for (const [key, payload] of raised) {
    const card = readHqIntake(payload)
    if (
      card &&
      hqIsDirectDm(card) &&
      card.authorSlackId &&
      !card.pasted &&
      !card.aiVia &&
      !card.sent &&
      !card.taken &&
      !card.deliveryPending &&
      !card.waitingReview &&
      card.noChat?.stop !== 'rejected' &&
      !handled.has(key) &&
      !marked.has(key) &&
      // Why: read in this pass and left out — the owner answered it, so the card is about to close.
      (!absorbed.has(key) || now.has(key))
    ) {
      open.set(key, card)
    }
  }
  return open
}

function joinedDraft(head: HqIntakeDraft, lines: readonly HqIntakeDraft[]): HqIntakeDraft | null {
  const added = lines
    .toSorted((a, b) => a.at - b.at)
    .flatMap((line) => hqDmParts(line).map((part) => ({ ...part, joined: true as const })))
  const all = [...hqDmParts(head), ...added]
  if (all.reduce((size, part) => size + part.text.length + 1, -1) > HQ_INTAKE_TEXT_MAX) {
    return null
  }
  return {
    ...hqJoinDm(all),
    // Why the strictest of them: joining must not let a line go where it could not go alone.
    ...([head, ...lines].some((line) => line.noStart) ? { noStart: true as const } : {})
  }
}

/** What the model said of a message, until its words change: nothing is asked about twice, but for one held
 *  for the owner's own answer, which is asked about again once the wait is over. */
export function hqCaseMemory(): Map<string, Verdict> {
  return new Map()
}

const KEPT_MS = 7 * 86_400_000

export async function hqOneCardPerCase(
  input: HqCaseInput,
  deps: HqCaseDeps,
  memory: Map<string, Verdict>
): Promise<HqIntakeDraft[]> {
  const open = openCards(input)
  const home = new Map<string, string>()
  for (const [key, card] of open) {
    for (const part of card.dmParts ?? []) {
      if (part.joined) {
        home.set(hqIntakeKey({ channel: card.channel, ts: part.ts }), key)
      }
    }
  }
  const joins = new Map<string, HqIntakeDraft[]>()
  const join = (to: string, draft: HqIntakeDraft): void => {
    joins.set(to, [...(joins.get(to) ?? []), draft])
  }
  const talked = deps.store.read().talked ?? {}
  const hidden = new Map<string, HqIntakeDraft>()
  const gone = new Set<string>()
  const waits = new Set(input.waiting.map((draft) => hqIntakeKey(draft)))
  const asking = new Map<string, HqIntakeDraft[]>()
  const hide = (key: string, draft: HqIntakeDraft): void => {
    // Why not yet for a held one: his own answer may still come, and it is shown to nobody meanwhile.
    if (!waits.has(key)) {
      hidden.set(key, draft)
      gone.add(key)
    }
  }
  for (const draft of [...input.mentioned, ...input.waiting]) {
    const key = hqIntakeKey(draft)
    if (
      !hqIsDirectDm(draft) ||
      !draft.authorSlackId ||
      open.has(key) ||
      // Why: a line under his 👾 leaves the card it had joined.
      input.marked.has(key)
    ) {
      continue
    }
    const at = home.get(key)
    if (at) {
      join(at, draft)
      gone.add(key)
      continue
    }
    if (input.raised.has(key)) {
      continue
    }
    const version = hqDirectVersion(draft)
    const asked = waits.has(key) ? `held ${version}` : version
    if (talked[key]?.version === version) {
      hide(key, draft)
      continue
    }
    const known = memory.get(key)
    if (known?.version === asked) {
      if (known.talk) {
        hide(key, draft)
      }
      continue
    }
    asking.set(lane(draft), [...(asking.get(lane(draft)) ?? []), draft])
  }
  await Promise.all(
    [...asking].map(async ([person, drafts]) => {
      const fresh = drafts
        .toSorted((a, b) => a.at - b.at)
        .map((draft, i) => ({ id: `m${i + 1}`, draft }))
      const cards = [...open]
        .filter(([, card]) => lane(card) === person)
        .toSorted(([, a], [, b]) => a.at - b.at)
        .map(([key, card], i) => ({ id: `card${i + 1}`, key, draft: card }))
      const talk = input.talks.get(fresh[0].draft.channel) ?? []
      const at = new Map<string, string>()
      for (const { id, draft } of [...cards, ...fresh]) {
        for (const ts of [draft.ts, ...(draft.more ?? [])]) {
          at.set(ts, id)
        }
      }
      const restOf = new Map<string, string>()
      for (const { id, draft } of fresh) {
        const above = at.get(hqCaseLineAbove(draft, talk)?.ts ?? '')
        if (above && above !== id) {
          restOf.set(id, above)
        }
      }
      const needed =
        fresh.some(({ id, draft }) => !restOf.has(id) && hqCaseMayBeTalk(draft, talk)) ||
        fresh.some(({ id }, i) => !restOf.has(id) && cards.length + i > 0)
      const said = needed
        ? await deps.model({ author: fresh[0].draft.author, talk, cards, fresh }).catch(() => null)
        : null
      const target = new Map(cards.map(({ id, key }) => [id, key]))
      const byId = new Map(fresh.map(({ id, draft }) => [id, draft]))
      for (const { id, draft } of fresh) {
        const key = hqIntakeKey(draft)
        const above = restOf.get(id)
        const verdict = above ? { same: above, talk: false } : said?.get(id)
        const version = `${waits.has(key) ? 'held ' : ''}${hqDirectVersion(draft)}`
        if (!verdict) {
          if (waits.has(key)) {
            memory.set(key, { version, at: draft.at, talk: false })
          }
          continue
        }
        const aside = !!said?.get(id)?.aside && !verdict.same && !waits.has(key)
        const to = verdict.same ? target.get(verdict.same) : aside ? cards.at(-1)?.key : undefined
        const head = verdict.same ? byId.get(verdict.same) : undefined
        if (to) {
          join(to, draft)
          target.set(id, to)
          gone.add(key)
          deps.note(
            draft,
            `joined the open card ${to}: ${aside ? 'a remark, nothing asked' : 'the same matter'}`
          )
          continue
        }
        // Why: two held messages, or a held one and a shown one, have no card to share yet.
        if (
          head &&
          !waits.has(key) &&
          !waits.has(hqIntakeKey(head)) &&
          !hidden.has(hqIntakeKey(head))
        ) {
          const top = target.get(verdict.same ?? '') ?? hqIntakeKey(head)
          join(top, draft)
          target.set(id, top)
          gone.add(key)
          deps.note(draft, `one card with ${top}: the same matter`)
          continue
        }
        memory.set(key, { version, at: draft.at, talk: verdict.talk })
        if (verdict.talk) {
          hide(key, draft)
        }
      }
    })
  )
  const drafts = input.mentioned.filter((draft) => !gone.has(hqIntakeKey(draft)))
  for (const [key, lines] of joins) {
    const at = drafts.findIndex((draft) => hqIntakeKey(draft) === key)
    const head = at === -1 ? open.get(key) : drafts[at]
    const whole = head && joinedDraft(head, lines)
    if (!whole) {
      // Why shown apart: no card may cut a person's words.
      drafts.push(...lines)
    } else if (at === -1) {
      drafts.push(whole)
    } else {
      drafts[at] = whole
    }
  }
  remember(deps, hidden, talked)
  for (const [key, { at }] of memory) {
    if (deps.now() - at > KEPT_MS) {
      memory.delete(key)
    }
  }
  return drafts
}

/** A restart must not raise a remark again. */
function remember(
  deps: HqCaseDeps,
  hidden: ReadonlyMap<string, HqIntakeDraft>,
  before: Record<string, { at: number; version: string }>
): void {
  const state = deps.store.read()
  const talked = Object.fromEntries(
    Object.entries(before).filter(([, { at }]) => deps.now() - at <= KEPT_MS)
  )
  for (const [key, draft] of hidden) {
    if (talked[key]?.version !== hqDirectVersion(draft)) {
      talked[key] = { at: draft.at, version: hqDirectVersion(draft) }
      deps.note(draft, 'no card: a remark in the owner’s own conversation, nothing asked')
    }
  }
  const lines = new Set([...hidden.values()].flatMap((draft) => idsOf(draft)))
  const held = state.held.filter(({ card }) => !lines.has(hqIntakeKey(card)))
  const next = { ...state, held, ...(Object.keys(talked).length ? { talked } : {}) }
  if (JSON.stringify(next) !== JSON.stringify(state)) {
    deps.store.write(next)
  }
}

const idsOf = (draft: HqIntakeDraft): string[] =>
  [draft.ts, ...(draft.more ?? [])].map((ts) => hqIntakeKey({ channel: draft.channel, ts }))

const memories = new WeakMap<HqDmTalkStore, Map<string, Verdict>>()

/** The poll's own call: with no model or no store the cards stay as the fold made them. */
export async function hqOnePerCase(
  deps: Pick<HqSlackIntakeDeps, 'sameCase' | 'raised' | 'handled' | 'noteMark' | 'now'>,
  read: Pick<ReturnType<typeof hqReadRequests>, 'mentioned' | 'absorbed' | 'talks' | 'waiting'>,
  marks: readonly HqIntakeDraft[],
  store: HqDmTalkStore | undefined
): Promise<HqIntakeDraft[]> {
  const { sameCase: model } = deps
  if (!model || !store) {
    return read.mentioned
  }
  const memory = memories.get(store) ?? hqCaseMemory()
  memories.set(store, memory)
  return hqOneCardPerCase(
    {
      ...read,
      raised: deps.raised(),
      handled: deps.handled?.() ?? new Set(),
      marked: new Set(marks.map((draft) => hqIntakeKey(draft)))
    },
    {
      model,
      store,
      now: deps.now,
      note: (draft, outcome) =>
        hqRouterNoteOnce(deps.noteMark ?? deps, hqIntakeKey(draft), outcome, deps.noteMark)
    },
    memory
  )
}
