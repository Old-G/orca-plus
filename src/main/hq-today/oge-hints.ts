// Custom build (oge-hint): reads the small file OGE keeps while its `cardHint` switch is on. No file, an old
// one or one of another shape means no hints: OGE is off, stopped or of another version.
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OgeAnswer, OgeHint, OgeHints, OgeNeeds, OgeTalk } from '../../shared/oge-answer'

const MAX_BYTES = 256 * 1024
/** OGE writes it every 12 s. */
const MAX_AGE_MS = 2 * 60_000

export const ogeHintsFile = (): string =>
  join(homedir(), 'Library', 'Application Support', 'og-plus', 'hints.json')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isName = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

function isHint(value: unknown): value is OgeHint {
  return (
    isRecord(value) &&
    (value.trust === 'sort' ||
      ((value.trust === 'exact' || value.trust === 'hint') && typeof value.chat === 'string')) &&
    isName(value.chat) &&
    isName(value.name) &&
    (value.work === undefined || typeof value.work === 'string')
  )
}

type Saved = { ok: true; saved: Record<string, unknown> & { at: number; hints: OgeHints } }
type Unread = { ok: false; why: 'no-file' | 'broken' }

async function readSaved(file: string): Promise<Saved | Unread> {
  const broken: Unread = { ok: false, why: 'broken' }
  try {
    const handle = await open(file, 'r')
    let text: string
    try {
      const { size } = await handle.stat()
      if (size > MAX_BYTES) {
        return broken
      }
      text = await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
    const saved: unknown = JSON.parse(text)
    if (
      !isRecord(saved) ||
      saved.v !== 1 ||
      typeof saved.at !== 'number' ||
      !isRecord(saved.hints)
    ) {
      return broken
    }
    const hints = Object.fromEntries(
      Object.entries(saved.hints).filter((entry): entry is [string, OgeHint] => isHint(entry[1]))
    )
    return { ok: true, saved: { ...saved, at: saved.at, hints } }
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT' ? { ok: false, why: 'no-file' } : broken
  }
}

const isOld = (at: number, now: number): boolean => Math.abs(now - at) > MAX_AGE_MS

export async function readOgeHints(file = ogeHintsFile(), now = Date.now()): Promise<OgeHints> {
  const read = await readSaved(file)
  return read.ok && !isOld(read.saved.at, now) ? read.saved.hints : {}
}

/** The file as read; its age is judged when it is used. `goodAt`: OGE's last pass over the inbox. */
export type OgeFile =
  | (Extract<OgeAnswer, { ok: true }> & { at: number; goodAt: number })
  | Extract<OgeAnswer, { ok: false }>

const needsOf = (value: unknown): OgeNeeds =>
  value === 'work' || value === 'talk' ? value : 'unsure'

const talkOf = (value: unknown): OgeTalk[] =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  Array.isArray(value.cards) &&
  value.cards.every((card) => typeof card === 'string')
    ? [{ id: value.id, cards: value.cards, needs: needsOf(value.needs) }]
    : []

export async function readOgeFile(file = ogeHintsFile()): Promise<OgeFile> {
  const read = await readSaved(file)
  if (!read.ok) {
    return read
  }
  const { at, goodAt, hints, talks } = read.saved
  return Array.isArray(talks) && typeof goodAt === 'number'
    ? { ok: true, at, goodAt, hints, talks: talks.flatMap(talkOf) }
    : { ok: false, why: 'old-format' }
}

export function ogeAnswerAt(file: OgeFile, now: number): OgeAnswer {
  if (!file.ok) {
    return file
  }
  if (isOld(file.at, now)) {
    return { ok: false, why: 'stale' }
  }
  return isOld(file.goodAt, now)
    ? { ok: false, why: 'not-reading' }
    : { ok: true, hints: file.hints, talks: file.talks }
}
