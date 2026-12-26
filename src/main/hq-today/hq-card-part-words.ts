// What one project's part of a card says, and whether its lead really took all of it (hq-card-parts).
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst'
import type { HqProjectSelection } from '../../shared/hq-send-to-project'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { CardPart } from '../orca-plus/pulse/pulse-card-parts'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { SendToProjectCard } from './hq-send-to-project'
import { takenBy } from './hq-taken-words'

export type Words = Pick<HqProjectSelection, 'note' | 'text'> & {
  mark: string
  prompt: string
  said: Record<string, string>
  /** The card as it was pressed; absent from a send recorded before it was kept. */
  pressed?: HqIntake
}
export type Split = NonNullable<
  ReturnType<ReturnType<OrcaRuntimeService['pulseIntake']>['parts']['of']>
>

/** Why not «went to»: a part is written before any other project has taken its own. */
export const markOf = (name: string, rest: readonly string[]) =>
  `your part — ${name}${rest.length ? `; the owner also chose ${rest.join(', ')}, not confirmed yet` : ''}`

/** A part is sent only whole: a line cut from it in the lead's queue leaves it unsent. */
export const carriedBy =
  (card: HqIntake, { words }: CardPart): ReturnType<SendToProjectCard['carried']> =>
  async ({ chat, operation, message }) => {
    const { pressed, prompt }: Words = JSON.parse(words)
    const lines = hqDmParts(pressed ?? card)
    if (lines.length < 2) {
      return (parts) => parts
    }
    const took = await takenBy(chat, operation, message, prompt)
    return took && (took(lines).length === lines.length ? (parts) => parts : () => [])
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
