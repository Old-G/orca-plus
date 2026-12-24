import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OgeVerifyContext } from '../../kernel/part'
import { isService } from '../talks/service-card'
import { parseLabelled, type Labelled, type LabelledSet } from '../shadow/labelled'

const ROUTER = '2026-12-23-router-pereborka'
const BACKEND = '2026-12-24-og-backend'

type DaySet = {
  name: 'base' | 'seen' | 'fresh' | 'live'
  labels: LabelledSet
  files: readonly string[]
  /** A copy taken later, next to `frozenDir`: that one was taken before this day began. */
  copy?: string
}

export const DAY_SETS: readonly DaySet[] = [
  {
    name: 'base',
    labels: 'base',
    files: [join(ROUTER, 'base-21.tsv'), join(ROUTER, 'base-22-23.tsv')]
  },
  { name: 'seen', labels: 'unseen', files: [join(BACKEND, 'unseen.tsv')] },
  { name: 'fresh', labels: 'fresh', files: [join(BACKEND, 'fresh-1617.tsv')] },
  { name: 'live', labels: 'live', files: [join(BACKEND, 'live-2412.tsv')], copy: '2026-12-24-day' }
]

/** The file that is not there yet, or null. */
export const missingFile = (set: DaySet, runsDir: string): string | null =>
  set.files.find((file) => !existsSync(join(runsDir, file))) ?? null

export const readDaySet = (set: DaySet, runsDir: string): Labelled[] =>
  set.files.flatMap((file) => parseLabelled(set.labels, readFileSync(join(runsDir, file), 'utf8')))

/** Mail is not copied; a request in it is one OGE never sees. */
export const isRead = ({ channel }: Labelled): boolean =>
  /^[CDG][A-Z0-9]+$/.test(channel) || isService(channel)

export const copyOf = (
  set: Pick<DaySet, 'copy'>,
  { frozenDir }: OgeVerifyContext
): string | undefined => (frozenDir && set.copy ? join(dirname(frozenDir), set.copy) : frozenDir)
