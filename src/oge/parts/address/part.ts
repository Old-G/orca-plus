import type { OgePart } from '../../kernel/part'
import { replayAddresses } from './address-replay'

export const addressPart: OgePart = {
  row: 'g4',
  name: 'address',
  verify: replayAddresses
}
