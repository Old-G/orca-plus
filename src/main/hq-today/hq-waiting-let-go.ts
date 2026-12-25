// Custom build (hq-waiting-by-meaning): a DM message near an open question need not be its answer. One that
// surely answers none is let go: the question stays open and the message stays on its own card.
import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hqIsDmNoise } from '../../shared/hq-dm-noise'
import { HQ_CASE_REST_MS } from '../../shared/hq-one-case'
import {
  HQ_ANSWER_WORDS,
  hqReplyEvidence,
  hqReplyOwnText,
  type HqReplyCandidate,
  type HqReplyPart
} from '../../shared/hq-waiting-intent'

/** Whether a DM message surely answers none of the questions; null when no model answered. */
export type HqAnswersNone = (
  questions: readonly string[],
  said: string,
  before: readonly string[]
) => Promise<boolean | null>

/** `shown`: it has a card, or the owner answered it himself; `held`: its card waits for his own answer. */
export type HqMessageCard = (channel: string, ts: string) => 'shown' | 'held' | null

type Freed = { at: number; text: string; waitings: string[] }

/** Messages let go, over a restart too: read again without the model, an old remark would close a question. */
export type HqLetGoStore = {
  read: () => Readonly<Record<string, Freed>>
  write: (rows: Record<string, Freed>) => void
  /** What the model said of a message this run, by its place, words and questions. */
  verdicts: Map<string, boolean>
}

export type HqLetGo = {
  answersNone: HqAnswersNone
  /** A fresh look at the cards, taken once per pass and only when needed. */
  cards: () => HqMessageCard
  store: HqLetGoStore
}

export type HqLetGoPart = HqReplyPart & { channel: string; message: { ts: string } }

const BEFORE_MS = 60 * 60_000
/** Why this long: a question's own thread is read for as long as the question is open. */
const KEPT_MS = 60 * 24 * 60 * 60_000
/** The request reader raises a card within this time (ms) or gives none. */
const CARD_LATE_MS = 5 * 60_000

/** What ties the words to a question: they name it (its link, a quote, its ticket), or they answer or share
 *  a word with it. */
export function hqReplyTie(
  text: string,
  candidates: readonly HqReplyCandidate[]
): 'names' | 'shares' | null {
  const ties = candidates.map((item) => hqReplyEvidence(text, item))
  if (ties.some(({ linked, matched }) => linked || matched)) {
    return 'names'
  }
  return HQ_ANSWER_WORDS.test(hqReplyOwnText(text)) || ties.some(({ common }) => common.length)
    ? 'shares'
    : null
}

const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

const keyOf = (part: HqLetGoPart): string => `${part.channel}|${part.message.ts}`

const asksOf = (part: HqLetGoPart): string[] =>
  part.candidates.filter(({ place }) => place !== 'elsewhere').map(({ waiting }) => waiting.id)

function isFreed(row: unknown): row is Freed {
  const { at, text, waitings } = (row ?? {}) as Partial<Freed>
  return typeof at === 'number' && typeof text === 'string' && Array.isArray(waitings)
}

export function hqLetGoFile(path: string): HqLetGoStore {
  let rows: Record<string, Freed> | null = null
  return {
    verdicts: new Map(),
    read: () => {
      if (!rows) {
        try {
          const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
          rows = Object.fromEntries(
            Object.entries(saved ?? {}).filter((entry): entry is [string, Freed] =>
              isFreed(entry[1])
            )
          )
        } catch {
          rows = {}
        }
      }
      return rows
    },
    write: (next) => {
      rows = next
      try {
        writeFileSync(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 })
        renameSync(`${path}.tmp`, path)
      } catch (error) {
        console.warn('[hq-slack-waiting] the messages let go were not saved:', error)
      }
    }
  }
}

/** One pass over the messages: `take` reads the group as before, `free` and `later` leave it. */
export function hqLetGoPass(deps: HqLetGo, all: readonly HqLetGoPart[], now: number) {
  let look: HqMessageCard | null = null
  const lastQuestion = new Map<string, number>()

  const cardOf = (group: readonly HqLetGoPart[]): 'shown' | 'held' | null => {
    look ??= deps.cards()
    const cards = group.map((part) => look?.(part.channel, part.message.ts) ?? null)
    return cards.includes(null) ? null : cards.includes('held') ? 'held' : 'shown'
  }

  const free = (group: readonly HqLetGoPart[]): void => {
    const rows = Object.fromEntries(
      Object.entries(deps.store.read()).filter(([, { at }]) => now - at <= KEPT_MS)
    )
    for (const part of group) {
      const text = hash(part.text)
      const known = rows[keyOf(part)]
      const before = known?.text === text ? known.waitings : []
      rows[keyOf(part)] = {
        at: part.at,
        text,
        waitings: [...new Set([...before, ...asksOf(part)])]
      }
    }
    deps.store.write(rows)
  }

  const saysNone = async (group: readonly HqLetGoPart[], text: string): Promise<boolean | null> => {
    const { channel, author, at, candidates } = group[0]
    const ids = candidates.map(({ waiting }) => waiting.id).toSorted()
    const key = JSON.stringify([channel, group.map(({ message }) => message.ts), hash(text), ids])
    const known = deps.store.verdicts.get(key)
    if (known !== undefined) {
      return known
    }
    const before = all
      .filter(
        (part) =>
          part.channel === channel &&
          part.author === author &&
          part.at < at &&
          at - part.at < BEFORE_MS
      )
      .toSorted((a, b) => a.at - b.at)
      .slice(-6)
      .map((part) => part.text)
    const questions = candidates.map(({ asked, waiting }) =>
      [asked, waiting.title, waiting.detail].filter(Boolean).join(' · ')
    )
    const none = await deps.answersNone(questions, text, before).catch(() => null)
    if (none !== null) {
      deps.store.verdicts.set(key, none)
    }
    return none
  }

  return {
    freed: (part: HqLetGoPart): boolean => {
      const row = deps.store.read()[keyOf(part)]
      return row?.text === hash(part.text) && asksOf(part).every((id) => row.waitings.includes(id))
    },
    /** A question of the person's own: with a silent model, what they add right after goes with it. */
    asked: (group: readonly HqLetGoPart[]): void => {
      lastQuestion.set(`${group[0].place}|${group[0].author}`, (group.at(-1) ?? group[0]).at)
    },
    judge: async (
      group: readonly HqLetGoPart[],
      text: string
    ): Promise<'take' | 'free' | 'later'> => {
      const { channel, place, author, at, candidates } = group[0]
      const tie = hqReplyTie(text, candidates)
      if (!channel.startsWith('D') || tie === 'names' || hqIsDmNoise(text)) {
        return 'take'
      }
      const card = cardOf(group)
      const late = now - (group.at(-1) ?? group[0]).at > CARD_LATE_MS
      if (!card && late) {
        return 'take'
      }
      const lane = `${place}|${author}`
      const rest = !tie && at - (lastQuestion.get(lane) ?? -Infinity) <= HQ_CASE_REST_MS
      if (!((await saysNone(group, text)) ?? rest)) {
        return 'take'
      }
      if (rest) {
        lastQuestion.set(lane, (group.at(-1) ?? group[0]).at)
      }
      if (card !== 'shown') {
        return 'later'
      }
      free(group)
      return 'free'
    }
  }
}
