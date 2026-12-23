// The router's step for a message whose project is known: the project's open lead takes it, wherever its tab
// lives, and only a project without one gets a new lead.
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { intakeTurn } from './hq-intake-turn'
import { canReceiveProjectIntake, projectChats } from './hq-project-launch'
import { projectLeadPrompt, withProjectLead } from './hq-project-lead'
import type { HeldLead } from './hq-project-lead-held'
import { projectLeadStop } from './hq-project-lead-stop'
import type { hqRouterAdmission } from './hq-router-guard'
import {
  HqRouterStopError,
  hqRouterRefusal,
  hqRouterUnsettled,
  type HqRouterPending,
  type HqRouterRefused,
  type HqRouterStarted
} from './hq-router-start-result'

type Placed = HqRouterStarted | HqRouterPending | HqRouterRefused | { held: HeldLead }

export function placeWithProjectLead({
  runtime,
  store,
  card,
  admission,
  project,
  review,
  bind,
  requireCurrent
}: {
  runtime: OrcaRuntimeService
  store: Store
  card: HqIntake
  admission: NonNullable<Awaited<ReturnType<typeof hqRouterAdmission>>>
  project: { repoId: string; name: string }
  review: boolean
  bind: (sessionId: string) => void
  /** Throws once the message, its project or the workspace is no longer what was decided on. */
  requireCurrent: () => void
}): Promise<Placed> {
  const place = async (heir?: string): Promise<Placed> => {
    const leads = await projectChats(runtime, store, {
      repoId: project.repoId,
      project: project.name,
      room: admission.room
    })
    const forward = hqIntakePrompt(
      { ...card, route: undefined },
      { projectName: project.name, note: '', triage: true }
    )
    const instruction = projectLeadPrompt(project.name, admission.room, forward)
    if (redactSecretLike(instruction) !== instruction) {
      return { refused: 'secret' as const }
    }
    let lead = leads.find()
    if (heir && lead?.sessionId !== heir) {
      return { refused: 'changed' as const }
    }
    if (lead && !canReceiveProjectIntake(lead.sessionId)) {
      const stop = projectLeadStop(lead.sessionId)
      if (review && stop === 'lead-permission') {
        return { held: { project: project.name, chat: lead.sessionId } }
      }
      return { refused: stop }
    }
    const launched = !lead
    const chosen = lead?.sessionId
    const validate = () => {
      requireCurrent()
      if (
        (lead && !canReceiveProjectIntake(lead.sessionId)) ||
        leads.find()?.sessionId !== lead?.sessionId
      ) {
        throw new HqRouterStopError('changed')
      }
    }
    // Why (22.12): the lead changed before anything was sent, so its recorded successor takes it, once.
    const successor = (stop: unknown) => {
      const next = !heir && chosen ? runtime.pulseRouter().liveChat(chosen) : chosen
      return stop instanceof HqRouterStopError && stop.stop === 'changed' && next !== chosen
        ? next
        : undefined
    }
    let result: Awaited<ReturnType<typeof intakeTurn>>
    try {
      result = await intakeTurn(runtime, {
        card,
        scope: admission.scope,
        prompt: instruction,
        settleReceipt: true,
        validate,
        discardUnused: leads.discard,
        target:
          lead?.sessionId ??
          (async () => {
            lead = await leads.launch()
            return lead
          })
      })
    } catch (error) {
      const next = successor(error)
      if (next) {
        return place(next)
      }
      throw error
    }
    if (result.state !== 'accepted') {
      const next = result.state === 'refused' ? successor(result.stopped) : undefined
      if (next) {
        return place(next)
      }
      return hqRouterUnsettled(result, launched, project)
    }
    bind(result.sessionId)
    return { sessionId: result.sessionId, title: `Lead · ${project.name}`, project }
  }
  return withProjectLead(project.repoId, () => place()).catch(hqRouterRefusal)
}
