import type { OgePart } from '../../kernel/part'
import { INBOX_CARDS, WAITING_ASKS } from './inbox-cards'
import { replayTalks } from './talk-replay'
import { TALK_MIGRATIONS } from './talk-store'

export const talksPart: OgePart = {
  row: 'g3',
  name: 'talks',
  migrations: TALK_MIGRATIONS,
  sources: [WAITING_ASKS, INBOX_CARDS],
  verify: replayTalks
}
