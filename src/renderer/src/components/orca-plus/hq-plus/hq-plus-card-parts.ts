// The owner's press on several projects at once: main keeps what each has, so nothing is remembered here.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  hqSendToProjectStop,
  type HqCardPart,
  type HqProjectSelection,
  type HqSendToProjectsResult
} from '../../../../../shared/hq-send-to-project'
import { untilTaken } from '../pulse-bell/hq-route-delivery'
import type { HqPlusResult } from './hq-plus-actions'
import type { HqPlusProjectPick } from './hq-plus-project-send'

const namesOf = (parts: readonly HqCardPart[], state: HqCardPart['state']): string =>
  parts
    .filter((part) => part.state === state)
    .map(({ name }) => name)
    .join(', ')

function whereItStands(parts: readonly HqCardPart[]): string {
  const [sent, waiting, stopped] = (['sent', 'waiting', 'stopped'] as const).map((state) =>
    namesOf(parts, state)
  )
  return [
    sent && translate('auto.hqPlus.parts.sent', 'Sent to: {{names}}.', { names: sent }),
    waiting &&
      translate('auto.hqPlus.parts.waiting', 'On its way to: {{names}}.', { names: waiting }),
    stopped && translate('auto.hqPlus.parts.stopped', 'Not sent to: {{names}}.', { names: stopped })
  ]
    .filter(Boolean)
    .join(' ')
}

/** Runs inside the card's settle, as the send to one project does. */
export async function sendHqPlusCardToProjects(
  projects: readonly HqPlusProjectPick[],
  chosen: HqProjectSelection
): Promise<HqPlusResult> {
  const { sendIntakeToProjects, intakeCardParts } = window.api.pulseBell
  if (!sendIntakeToProjects || !intakeCardParts) {
    return { ok: false, message: 'This Orca+ cannot send a card to several projects' }
  }
  const names = projects.map(({ name }) => name).join(', ')
  try {
    const { result } = await untilTaken(
      names,
      async (check): Promise<HqSendToProjectsResult> =>
        check
          ? ((await intakeCardParts(chosen)) ?? {
              state: 'refused',
              error: hqSendToProjectStop('gone').error
            })
          : sendIntakeToProjects(
              projects.map(({ slug }) => slug),
              chosen
            ),
      (one) => one.state === 'parts' && one.parts.some(({ state }) => state === 'waiting')
    )
    if (result.state === 'sent') {
      const has = result.names?.join(', ')
      if (result.edited) {
        return {
          ok: false,
          message: translate(
            'auto.hqPlus.parts.edited',
            'Sent to: {{names}}, as it was before the edit. The card has the new words.',
            { names: has }
          )
        }
      }
      toast.success(
        has
          ? translate('auto.hqPlus.parts.all', 'Sent to: {{names}}', { names: has })
          : translate('auto.hqPlus.parts.allHave', 'The project leads have it')
      )
      return { ok: true }
    }
    return {
      ok: false,
      message: result.state === 'parts' ? whereItStands(result.parts) : result.error
    }
  } catch (error) {
    // Main has the record: the card comes back with what each project has.
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
