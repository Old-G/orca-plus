// Custom build (hq-closed-did, owner 27.12): what each closed chat of the day did, for its row on the Board.
import { hqDid } from '../../shared/hq-status-line'
import { readLastAnswers } from './hq-stopped-lines'

/** Read as an open chat's answer is: a last turn that was cut off or failed said nothing. */
export async function closedChatsDid(
  sessionIds: readonly string[],
  read: typeof readLastAnswers = readLastAnswers
): Promise<Record<string, string>> {
  const answers = await read(sessionIds, sessionIds)
  return Object.fromEntries(
    [...answers].flatMap(([id, { text, before }]) => {
      const did = hqDid(before ?? text)
      return did ? [[id, did] as const] : []
    })
  )
}
