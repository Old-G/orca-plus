import type { OgePart } from '../../kernel/part'
import { startServing } from './mcp-server'
import { verifyServe } from './verify-serve'
import { keyCommand, workCommand } from './work-commands'

export const servePart: OgePart = {
  row: 'g8',
  name: 'serve',
  commands: { work: workCommand, key: keyCommand },
  start: startServing,
  verify: verifyServe
}
