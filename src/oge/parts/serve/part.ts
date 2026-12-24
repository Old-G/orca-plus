import type { OgePart } from '../../kernel/part'
import { startServing } from './mcp-server'
import { verifyServe } from './verify-serve'
import { tokenCommand, workCommand } from './work-commands'

export const servePart: OgePart = {
  row: 'g8',
  name: 'serve',
  commands: { work: workCommand, token: tokenCommand },
  start: startServing,
  verify: verifyServe
}
