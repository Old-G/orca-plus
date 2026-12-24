import type { OgePart } from '../../kernel/part'
import { SENDING_MIGRATIONS } from './send-book'

/** Nothing runs the door yet: the lines say what it holds. */
export const sendingPart: OgePart = {
  row: 'g5',
  name: 'sending',
  migrations: SENDING_MIGRATIONS,
  verify: ({ tx }) => [
    'SENDER fake',
    ...tx
      .all('SELECT state, COUNT(*) AS n FROM sending_request GROUP BY state ORDER BY state')
      .map((row) => `REQUESTS ${row.state}=${row.n}`)
  ]
}
