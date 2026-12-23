import type { HqIntake } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { projectIntakeEnabled } from './hq-project-intake-policy'
import { canReceiveProjectIntake, projectChats } from './hq-project-launch'
import { confirmedProject } from './hq-project-lead'
import { projectLeadStop } from './hq-project-lead-stop'
import type { RouterAdmission } from './hq-router-guard'

export type HeldLead = { project: string; chat: string }

/** What HQ is told about a lead the owner keeps outside Auto mode: its own steps would hand it the message. */
export function heldLeadLine(lead: HeldLead): string {
  return `The lead of project ${JSON.stringify(lead.project)} is chat ${JSON.stringify(lead.chat)}. It is not in Auto mode: never hand it this or another incoming message, directly or through another chat. If the work is that lead's, ask the owner.`
}

/** The confirmed project of the card, when the review may look for one. */
export function projectOfCard(
  store: Store,
  runtime: OrcaRuntimeService,
  admission: Pick<RouterAdmission, 'room' | 'source'>,
  card: HqIntake
) {
  return projectIntakeEnabled(store.getSettings(), admission.room, card)
    ? confirmedProject(
        admission.source,
        card,
        runtime.pulseRouter().roomWaitings(admission.source, card.authorSlackId, Date.now())
      )
    : null
}

/** The leads of the card's project whose mode keeps incoming messages out, also when several are open. */
export async function heldLeadsOf(
  store: Store,
  runtime: OrcaRuntimeService,
  admission: Pick<RouterAdmission, 'room' | 'source'>,
  card: HqIntake
): Promise<HeldLead[]> {
  const project = projectOfCard(store, runtime, admission, card)
  if (!project) {
    return []
  }
  try {
    const { repoId, name } = project
    const leads = await projectChats(runtime, store, {
      repoId,
      project: name,
      room: admission.room
    })
    return leads
      .candidates()
      .map(({ sessionId }) => sessionId)
      .filter(
        (chat) => !canReceiveProjectIntake(chat) && projectLeadStop(chat) === 'lead-permission'
      )
      .map((chat) => ({ project: name, chat }))
  } catch {
    return []
  }
}
