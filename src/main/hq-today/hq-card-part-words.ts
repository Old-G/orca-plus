// What one project's part of a card says, and whether its lead really took all of it (hq-card-parts).
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst'
import type { HqProjectSelection } from '../../shared/hq-send-to-project'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { CardPart } from '../orca-plus/pulse/pulse-card-parts'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { SendToProjectCard } from './hq-send-to-project'
import { takenTurn } from './hq-taken-words'

export type Words = Pick<HqProjectSelection, 'note' | 'text'> & {
  mark: string
  prompt: string
  said: Record<string, string>
}
export type Split = NonNullable<
  ReturnType<ReturnType<OrcaRuntimeService['pulseIntake']>['parts']['of']>
>

/** Why not «went to»: a part is written before any other project has taken its own. */
export const markOf = (name: string, rest: readonly string[]) =>
  `your part — ${name}${rest.length ? `; the owner also chose ${rest.join(', ')}, not confirmed yet` : ''}`

/** All a part brings from its source, in one piece: from the end of the owner's note to the end of the quote. */
function sourceOf({ prompt, mark }: Words): string | null {
  const start = prompt.indexOf(mark)
  const end = prompt.lastIndexOf('\n"""')
  return start !== -1 && end > start ? prompt.slice(start + mark.length + 1, end + 4) : null
}

/** A part is sent only whole. In the lead's queue the owner may edit his note; any change to the source
 *  leaves the part unsent. */
export const carriedBy =
  ({ words }: CardPart): ReturnType<SendToProjectCard['carried']> =>
  async ({ chat, operation, message }) => {
    const took = await takenTurn(chat, operation, message)
    if (!took) {
      return null
    }
    const source = sourceOf(JSON.parse(words))
    const whole = took.edited === null || (source !== null && took.edited.includes(source))
    return (parts) => (whole ? parts : [])
  }

/** Only the messages of the first press: a line that came later goes on its own. */
export function pressedLines(card: HqIntake, { matched }: Split): HqIntake {
  const all = hqDmParts(card)
  const pressed = all.filter((part) =>
    [part.ts, ...(part.more ?? [])].every((ts) => matched.has(ts))
  )
  return pressed.length === 0 || pressed.length === all.length ? card : hqJoinDm(pressed)
}

/** What each message says, by its id: a line that has left the card since is no edit. */
export const saidIn = (card: HqIntake): Record<string, string> =>
  Object.fromEntries(
    hqDmParts(card).map(({ ts, text, links, files, ownerTasks }) => [
      ts,
      JSON.stringify([text, links, files, ownerTasks ?? []])
    ])
  )
