// The owner's press on a project of a card: one send, then only checks until its lead has the message.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hqIntakeContent } from '../../../../../shared/hq-intake-content'
import {
  HQ_WORDS_NOT_SENT,
  type HqOpenLead,
  type HqProjectSelection,
  type HqSendToProjectResult
} from '../../../../../shared/hq-send-to-project'
import { readHqIntake, type HqIntakeSelection } from '../../../../../shared/hq-slack-intake'
import { untilTaken } from '../pulse-bell/hq-route-delivery'
import type { HqPlusResult } from './hq-plus-actions'

export type HqPlusProjectPick = { slug: string; name: string }

type Card = Pick<HqIntakeSelection, 'id' | 'refId'>
export type HqPlusProjectLeads = { project: HqPlusProjectPick; leads: readonly HqOpenLead[] }

/** Sends with no final answer, their project and the owner's words that went (null: not his): the next
 *  press only asks where the send stands. */
const unanswered = new Map<string, { project: HqPlusProjectPick; words: string | null }>()
/** The chats offered after a project turned out to have several leads; kept while the card is redrawn. */
const severalLeads = new Map<string, HqPlusProjectLeads>()

/** As main keys a send: a card that says something new is another message. */
function keyOf({ id, refId }: Card): string {
  const intake = readHqIntake(refId)
  return `${id}\0${intake ? hqIntakeContent(intake) : refId}`
}

const wordsOf = ({ note, text }: HqIntakeSelection): string =>
  JSON.stringify([note?.trim() ?? '', text ?? null])
const NO_WORDS = wordsOf({ id: '', refId: null })

export function hqPlusSeveralLeads(card: Card): HqPlusProjectLeads | null {
  return severalLeads.get(keyOf(card)) ?? null
}

/** Main says only that the words did not go: the note must outlive the card that closes behind it. */
function sayWordsStayed(notice: string, note = ''): void {
  toast.warning(notice, {
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    ...(note.trim()
      ? {
          description: note,
          descriptionClassName: 'max-h-[40vh] overflow-y-auto whitespace-pre-wrap',
          action: {
            label: translate('auto.hqPlus.project.copyNote', 'Copy note'),
            onClick: () => void window.api.ui.writeClipboardText(note)
          }
        }
      : {})
  })
}

const wentElsewhere = (result: { project: string }, project: HqPlusProjectPick): boolean =>
  result.project.toLowerCase() !== project.slug.toLowerCase()

const sentBefore = (name: string): string =>
  translate('auto.hqPlus.project.sentBefore', 'It had already gone to «{{name}}»', { name })

function sayWhereItWent(
  result: Extract<HqSendToProjectResult, { state: 'sent' }>,
  project: HqPlusProjectPick
): void {
  toast.success(
    wentElsewhere(result, project)
      ? sentBefore(result.project)
      : result.started
        ? translate('auto.hqPlus.project.started', '«{{name}}»: a new lead has the message', {
            name: project.name
          })
        : translate('auto.hqPlus.project.sent', 'Sent to the lead of «{{name}}»', {
            name: project.name
          })
  )
}

/** Runs inside the card's settle, which refuses any other send of the card meanwhile. */
export async function sendHqPlusCardToProject(
  project: HqPlusProjectPick,
  chosen: HqProjectSelection
): Promise<HqPlusResult> {
  const key = keyOf(chosen)
  severalLeads.delete(key)
  const words = wordsOf(chosen)
  const earlier = unanswered.get(key)
  // Why here: main says nothing of the words of a press that only checks.
  const wordsStay = earlier !== undefined && words !== NO_WORDS && words !== earlier.words
  let notice = ''
  const refused = (why: string): HqPlusResult => ({
    ok: false,
    message: [why, notice].filter(Boolean).join(' ')
  })
  const ask = async (check: boolean): Promise<HqSendToProjectResult> => {
    const send = window.api.pulseBell.sendIntakeToProject
    if (!send) {
      throw new Error('This Orca+ cannot send a card to a project')
    }
    const result = await send(
      project.slug,
      check || earlier !== undefined ? { ...chosen, check: true } : chosen
    )
    const said =
      result.state === 'refused' ? null : (result.notice ?? (wordsStay ? HQ_WORDS_NOT_SENT : null))
    // Why at once: the checks that follow do not repeat it.
    if (said && !notice) {
      notice = said
      sayWordsStayed(notice, chosen.note)
    }
    return result
  }
  const keepUnanswered = (): void =>
    void unanswered.set(key, earlier ?? { project, words: notice ? null : words })
  let result: HqSendToProjectResult
  try {
    result = (
      await untilTaken(project.name, ask, ({ state }) => state === 'waiting', {
        card: chosen.id,
        holder: (one) => (one.state === 'waiting' ? one.waitingFor : undefined),
        stands: (one) => (one.state === 'waiting' ? one.note : ''),
        saying: translate('auto.hqPlus.project.opening', 'Opening the lead of «{{name}}»…', {
          name: project.name
        })
      })
    ).result
  } catch (error) {
    // Why: a lost answer says nothing of the message, which may have gone.
    keepUnanswered()
    console.warn('[hq-plus] no answer to a card sent to a project:', error)
    return refused(
      translate(
        'auto.hqPlus.project.noAnswer',
        'No answer from the project: its lead may already have the message. Press again to check; if the card has changed since, that sends it anew.'
      )
    )
  }
  if (result.state === 'waiting') {
    keepUnanswered()
    return refused(result.note)
  }
  unanswered.delete(key)
  if (result.state === 'sent') {
    sayWhereItWent(result, project)
    return { ok: true }
  }
  if (result.state === 'partial') {
    return refused(
      wentElsewhere(result, project) ? `${sentBefore(result.project)}. ${result.note}` : result.note
    )
  }
  if (result.leads?.length) {
    // Why: a check, or a press that joined another device's, answers for the project named there.
    const asked = earlier?.project ?? project
    const named = result.project
    const theirs =
      named && wentElsewhere({ project: named }, asked) ? { slug: named, name: named } : asked
    severalLeads.set(key, { project: theirs, leads: result.leads })
  }
  return refused(result.error)
}
