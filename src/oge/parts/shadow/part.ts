import type { OgePart } from '../../kernel/part'
import { verifyShadow } from './verify-shadow'

export const shadowPart: OgePart = { row: 'g9', name: 'shadow', verify: verifyShadow }
