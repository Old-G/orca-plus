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
import type { SendPresses } from './hq-send-presses'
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

type Taken = Extract<Awaited<ReturnType<typeof intakeTurn>>, { state: 'accepted' }>
type Placed = HqRouterStarted | HqRouterPending | HqRouterRefused | { held: HeldLead }

/** Leads opened here whose first turn was not taken: such a chat may stay open without its instructions. */
const unbriefed = new Set<string>()

export function placeWithProjectLead({
  runtime,
  store,
  card,
  admission,
  project,
  review,
  bind,
  owner,
  requireCurrent
}: {
  runtime: OrcaRuntimeService
  store: Store
  card: HqIntake
  admission: NonNullable<Awaited<ReturnType<typeof hqRouterAdmission>>>
  project: { repoId: string; name: string }
  review: boolean
  /** Runs before the next message for this project is looked at. */
  bind: (taken: Taken, launched: boolean) => void
  /** The owner pressed this project: his own words go, in Manual too, whatever mode the lead is in. */
  owner?: {
    prompt: string
    carried: Parameters<typeof intakeTurn>[1]['carried']
    /** The router gave this lead the whole card already: nothing is sent. */
    has: (chat: string) => boolean
    /** The one he picked among several leads. */
    lead?: string
    presses?: SendPresses
  }
  /** Throws once the message, its project or the workspace is no longer what was decided on. */
  requireCurrent: () => void
}): Promise<Placed> {
  const place = async (heir?: string): Promise<Placed> => {
    const leads = await projectChats(runtime, store, {
      repoId: project.repoId,
      project: project.name,
      room: admission.room
    })
    const forward =
      owner?.prompt ??
      hqIntakePrompt(
        { ...card, route: undefined },
        { projectName: project.name, note: '', triage: true }
      )
    const asLead = projectLeadPrompt(project.name, admission.room, forward)
    if (!owner && redactSecretLike(asLead) !== asLead) {
      return { refused: 'secret' as const }
    }
    const pick = () => {
      const picked = owner?.lead
      if (!picked) {
        return leads.find()
      }
      const found = leads.candidates().find(({ sessionId }) => sessionId === picked)
      if (!found) {
        throw new HqRouterStopError('changed')
      }
      return found
    }
    let lead = pick()
    // An open lead has its role already; the owner's press brings it the message alone.
    const instruction = owner && lead && !unbriefed.has(lead.sessionId) ? forward : asLead
    if (heir && lead?.sessionId !== heir) {
      return { refused: 'changed' as const }
    }
    if (lead && owner?.has(lead.sessionId)) {
      requireCurrent()
      return { sessionId: lead.sessionId, title: `Lead · ${project.name}`, project }
    }
    if (!owner && lead && !canReceiveProjectIntake(lead.sessionId)) {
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
        (!owner && lead && !canReceiveProjectIntake(lead.sessionId)) ||
        pick()?.sessionId !== lead?.sessionId
      ) {
        throw new HqRouterStopError('changed')
      }
    }
    // Why (22.12): the lead changed before anything was sent, so its recorded successor takes it, once.
    // Never for a chat the owner picked by name: his words are for that one.
    const successor = (stop: unknown) => {
      const next = !heir && !owner?.lead && chosen ? runtime.pulseRouter().liveChat(chosen) : chosen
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
        ...(owner
          ? { owner: true, carried: owner.carried, presses: owner.presses }
          : { settleReceipt: true }),
        validate,
        discardUnused: leads.discard,
        target:
          lead?.sessionId ??
          (async () => {
            lead = await leads.launch()
            unbriefed.add(lead.sessionId)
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
    unbriefed.delete(result.sessionId)
    bind(result, launched && !result.recovered)
    return { sessionId: result.sessionId, title: `Lead · ${project.name}`, project }
  }
  return withProjectLead(project.repoId, () => place()).catch(hqRouterRefusal)
}
