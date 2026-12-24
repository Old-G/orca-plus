import type { OgePart } from '../../kernel/part'
import { replayAddresses } from './address-replay'
import { ADDRESS_MIGRATIONS, answerNew } from './address-store'
import { startHintFile } from './hint-file'

export const addressPart: OgePart = {
  row: 'g4',
  name: 'address',
  migrations: ADDRESS_MIGRATIONS,
  onEvents: answerNew,
  start: startHintFile,
  verify: replayAddresses
}
