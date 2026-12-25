// The owner's press on a project of a card: one send, then only checks until its lead has the message.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { HqOpenLead, HqSendToProjectResult } from '../../../../../shared/hq-send-to-project'
import type { HqIntakeSelection } from '../../../../../shared/hq-slack-intake'
import { untilTaken } from '../pulse-bell/hq-route-delivery'
import { hqInboxCardId } from './hq-card-settling'
import type { HqPlusResult } from './hq-plus-actions'

export type HqPlusProjectPick = { slug: string; name: string }

/** Cards whose send has no final answer: the next press only asks where it stands. */
const unanswered = new Set<string>()
/** The chats offered after a project turned out to have several leads; kept while the card is redrawn. */
const severalLeads = new Map<string, readonly HqOpenLead[]>()

export function hqPlusSeveralLeads(itemId: string): readonly HqOpenLead[] {
  return severalLeads.get(hqInboxCardId(itemId)) ?? []
}

function sayWhereItWent(
  result: Extract<HqSendToProjectResult, { state: 'sent' }>,
  project: HqPlusProjectPick
): void {
  toast.success(
    result.project.toLowerCase() !== project.slug.toLowerCase()
      ? translate('auto.hqPlus.project.sentBefore', 'It had already gone to «{{name}}»', {
          name: result.project
        })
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
  chosen: HqIntakeSelection
): Promise<HqPlusResult> {
  const cardId = hqInboxCardId(chosen.id)
  severalLeads.delete(cardId)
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
      check || unanswered.has(cardId) ? { ...chosen, check: true } : chosen
    )
    // Why at once: the checks that follow do not repeat it.
    if ('notice' in result && result.notice) {
      notice = result.notice
      toast.warning(notice, { duration: Number.POSITIVE_INFINITY, closeButton: true })
    }
    return result
  }
  let result: HqSendToProjectResult
  try {
    result = (
      await untilTaken(
        project.name,
        ask,
        ({ state }) => state === 'waiting',
        translate('auto.hqPlus.project.opening', 'Opening the lead of «{{name}}»…', {
          name: project.name
        })
      )
    ).result
  } catch (error) {
    // Why: a lost answer says nothing of the message, which may have gone.
    unanswered.add(cardId)
    console.warn('[hq-plus] no answer to a card sent to a project:', error)
    return refused(
      translate(
        'auto.hqPlus.project.noAnswer',
        'No answer from the project. Press it again to check; nothing is sent twice.'
      )
    )
  }
  if (result.state === 'waiting') {
    unanswered.add(cardId)
    return refused(result.note)
  }
  unanswered.delete(cardId)
  if (result.state === 'sent') {
    sayWhereItWent(result, project)
    return { ok: true }
  }
  if (result.state === 'partial') {
    return refused(result.note)
  }
  if (result.leads?.length) {
    severalLeads.set(cardId, result.leads)
  }
  return refused(result.error)
}
