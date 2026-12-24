import type { OgePart } from '../../kernel/part'
import { noteReady } from './live-flow'
import { verifyShadow } from './verify-shadow'

export const shadowPart: OgePart = {
  row: 'g9',
  name: 'shadow',
  onEvents: noteReady,
  verify: verifyShadow
}
