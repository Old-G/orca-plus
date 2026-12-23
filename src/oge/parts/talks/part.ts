import type { OgePart } from '../../kernel/part'
import { INBOX_CARDS } from './inbox-cards'
import { replayTalks } from './talk-replay'
import { TALK_MIGRATIONS } from './talk-store'

export const talksPart: OgePart = {
  row: 'g3',
  name: 'talks',
  migrations: TALK_MIGRATIONS,
  sources: [INBOX_CARDS],
  verify: replayTalks
}
