// The hint on a project's button, by the checks the send itself makes.
import {
  HQ_PROJECT_LEAD_STATES_MAX,
  hqSendRefusal,
  type HqProjectLeadState,
  type HqSendToProjectStop
} from '../../shared/hq-send-to-project'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { openLeadsOf } from './hq-open-leads'
import { projectChats } from './hq-project-launch'
import { hqRouterRefusal } from './hq-router-start-result'
import {
  cardStop,
  isSelection,
  ledProject,
  projectFor,
  type SendToProjectCard
} from './hq-send-to-project'

/** What each project's button would do now. Opens and sends nothing. */
export async function projectLeadStates(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard,
  slugs: unknown,
  chosen: unknown
): Promise<HqProjectLeadState[]> {
  const asked = (Array.isArray(slugs) ? slugs : []).filter(
    (slug): slug is string => typeof slug === 'string' && !!slug
  )
  const stateOf = async (slug: string): Promise<HqProjectLeadState> => {
    const blocked = (reason: HqSendToProjectStop): HqProjectLeadState => ({
      slug,
      state: 'blocked',
      ...hqSendRefusal(reason)
    })
    try {
      const card = isSelection(chosen) ? cards.current(chosen) : null
      const stop = isSelection(chosen) ? cardStop(cards, chosen, card) : 'gone'
      if (stop || !card || !isSelection(chosen)) {
        return blocked(stop ?? 'gone')
      }
      const project = await projectFor(runtime, store, cards, slug, chosen, card)
      if (typeof project === 'string') {
        return blocked(project)
      }
      const target = ledProject(project)
      const chats = await projectChats(runtime, store, target)
      try {
        const lead = chats.find()
        return lead ? { slug, state: 'open', sessionId: lead.sessionId } : { slug, state: 'new' }
      } catch (error) {
        const { refused } = hqRouterRefusal(error)
        return refused === 'lead-opening'
          ? { slug, state: 'opening' }
          : refused === 'several-leads'
            ? { ...blocked(refused), leads: await openLeadsOf(runtime, store, target) }
            : blocked(refused)
      }
    } catch (error) {
      return blocked(hqRouterRefusal(error).refused)
    }
  }
  return Promise.all([...new Set(asked)].slice(0, HQ_PROJECT_LEAD_STATES_MAX).map(stateOf))
}
