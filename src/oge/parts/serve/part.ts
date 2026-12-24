import type { OgePart } from '../../kernel/part'
import { workCommand } from './work-commands'

export const servePart: OgePart = { row: 'g8', name: 'serve', commands: { work: workCommand } }
