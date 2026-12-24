import type { OgePart } from '../../kernel/part'
import { verifyDays } from './verify-days'
import { verifyExternal } from './verify-external'

export const measurePart: OgePart = { row: 'l0', name: 'measure', verify: verifyDays }
export const externalPart: OgePart = { row: 'l7', name: 'external', verify: verifyExternal }
