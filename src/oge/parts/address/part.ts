import type { OgePart } from '../../kernel/part'
import { ADDRESS_MIGRATIONS, answerNew } from './address-store'

export const addressPart: OgePart = {
  row: 'g4',
  name: 'address',
  migrations: ADDRESS_MIGRATIONS,
  onEvents: answerNew
}
