import type { OgePart } from '../../kernel/part'
import { TALK_MIGRATIONS } from './talk-store'

export const talksPart: OgePart = { row: 'g3', name: 'talks', migrations: TALK_MIGRATIONS }
