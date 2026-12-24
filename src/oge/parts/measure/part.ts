import type { OgePart } from '../../kernel/part'
import { verifyDays } from './verify-days'

export const measurePart: OgePart = { row: 'l0', name: 'measure', verify: verifyDays }
