import type { OgePart } from '../../kernel/part'
import { placeWorks } from './work-events'
import { WORK_SOURCES } from './work-sources'
import { WORK_MIGRATIONS } from './work-tables'
import { verifyWorks } from './verify-works'

export const worksPart: OgePart = {
  row: 'g2',
  name: 'works',
  migrations: WORK_MIGRATIONS,
  sources: WORK_SOURCES,
  onEvents: placeWorks,
  verify: verifyWorks
}
