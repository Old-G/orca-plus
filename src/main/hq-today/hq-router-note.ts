import { hqRouterMarkLine } from './hq-router'
import { writeHqRouterLog } from './hq-router-log'

/** One outcome of a card in logs/hq-router.log. */
export function hqRouterNote(key: string, outcome: string): void {
  hqRouterMarkLine(key, outcome, writeHqRouterLog, Date.now())
}
