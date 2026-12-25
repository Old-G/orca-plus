// The owner's press on a project: its open lead gets the card, a project without one gets a chat that leads it.
// The window and the phone call the same function; the card's own state stays with register-hq-slack-intake.
import { hqIntakePrompt, type HqIntake, type HqIntakeSelection } from '../../shared/hq-slack-intake'
import { hqSendToProjectStop, type HqSendToProjectResult } from '../../shared/hq-send-to-project'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterLogKey } from './hq-intake-close-route'
import type { intakeTurn } from './hq-intake-turn'
import {
  guardedIntake,
  hqRouterAdmission,
  requireCurrentRoute,
  type RouterAdmission
} from './hq-router-guard'
import { placeWithProjectLead } from './hq-router-project-lead'
import { HqRouterStopError } from './hq-router-start-result'

type Accepted = { sessionId: string; admitted: HqIntake; tabId?: string }

/** The card as the owner pressed it, and what happens to it once a chat has it. */
export type SendToProjectCard = {
  current: (chosen: HqIntakeSelection) => HqIntake | null
  /** A card of the older path: it has no receipt that could stop a second send. */
  legacy: (chosen: HqIntakeSelection) => boolean
  takenBy: (chosen: HqIntakeSelection, card: HqIntake) => string | null
  /** With `check`: where the earlier send stands; undefined when this press is free to send. */
  earlier: (
    chosen: HqIntakeSelection,
    card: HqIntake
  ) => Promise<{ state: string; sessionId?: string } | null | undefined>
  others: (
    chosen: HqIntakeSelection,
    admit: (card: HqIntake) => Promise<RouterAdmission | null>
  ) => Promise<RouterAdmission[] | null>
  everyLine: (prompt: string, chosen: HqIntakeSelection, card: HqIntake) => string
  carried: () => Parameters<typeof intakeTurn>[1]['carried']
  finish: (
    action: 'send' | 'start',
    chosen: HqIntakeSelection,
    card: HqIntake,
    taken: Accepted,
    admission: RouterAdmission
  ) => Promise<void>
  /** Whether the router already gave this chat every message of the card. */
  has: (chosen: HqIntakeSelection, card: HqIntake, chat: string) => boolean
  /** Closes a card the router's own send had already brought to the chat. */
  closeHad: (chosen: HqIntakeSelection, chat: string) => Promise<void>
  /** Closes the card its chat has whole; one it has only a part of stays open. */
  close: (chosen: HqIntakeSelection, card: HqIntake, chat: string) => Promise<void>
  returned: (card: HqIntake) => void
}

const isSelection = (raw: unknown): raw is HqIntakeSelection => {
  if (!raw || typeof raw !== 'object') {
    return false
  }
  const { id, refId, note, text } = raw as Record<string, unknown>
  return (
    typeof id === 'string' &&
    typeof refId === 'string' &&
    (note === undefined || typeof note === 'string') &&
    (text === undefined || typeof text === 'string')
  )
}

const waiting = (sessionId?: string): HqSendToProjectResult => ({
  ...hqSendToProjectStop('pending'),
  canCheck: true,
  ...(sessionId ? { waitingFor: sessionId } : {})
})

export async function sendToProject(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard,
  slug: unknown,
  chosen: unknown
): Promise<HqSendToProjectResult> {
  if (typeof slug !== 'string' || !slug || !isSelection(chosen)) {
    return hqSendToProjectStop('gone')
  }
  const card = cards.current(chosen)
  if (cards.legacy(chosen) || (card && !guardedIntake(card))) {
    return hqSendToProjectStop('unsupported')
  }
  if (!card) {
    return hqSendToProjectStop('gone')
  }
  const earlier = await cards.earlier(chosen, card)
  if (earlier !== undefined) {
    if (earlier?.state === 'accepted' && earlier.sessionId) {
      await cards.close(chosen, card, earlier.sessionId)
      return { ok: true, sessionId: earlier.sessionId, started: false }
    }
    if (earlier?.state === 'routed') {
      return {
        ...hqSendToProjectStop('routed'),
        ...(earlier.sessionId ? { waitingFor: earlier.sessionId } : {})
      }
    }
    return !earlier || earlier.state === 'refused'
      ? hqSendToProjectStop('gone')
      : earlier.state === 'rejected'
        ? hqSendToProjectStop('rejected')
        : waiting(earlier.sessionId)
  }
  const path = () => store.getSettings().hqPath
  const hqPath = path()
  const pages = hqPath ? await listHqProjectPages(hqPath).catch(() => []) : []
  const wanted = slug.toLowerCase()
  const page = pages.find((one) => one.slug.toLowerCase() === wanted)
  if (!page) {
    return hqSendToProjectStop('no-project')
  }
  const repo = store.getRepo(page.repoId)
  if (!repo) {
    return hqSendToProjectStop('no-workspace')
  }
  if (repo.connectionId) {
    return hqSendToProjectStop('remote')
  }
  if (repo.path === hqPath) {
    return hqSendToProjectStop('hq')
  }
  const admit = (one: HqIntake) =>
    hqRouterAdmission(runtime, path, one, 'manual-start', undefined, repo.id, true)
  const admission = await admit(card)
  const others = admission && (await cards.others(chosen, admit))
  const name = admission?.source.projectOfRepo.get(repo.id)
  if (!cards.current(chosen)) {
    return hqSendToProjectStop('gone')
  }
  if (!admission || !others || name?.toLowerCase() !== wanted) {
    // Why: allowed without this project, the message has a room, and it is another one.
    const elsewhere =
      !admission &&
      (await hqRouterAdmission(runtime, path, card, 'manual-start', undefined, null, true))
    return hqSendToProjectStop(elsewhere ? 'other-room' : 'unverified')
  }
  const current = () => {
    const live = store.getRepo(repo.id)
    return (
      !!cards.current(chosen) &&
      // Why: a second press waits behind the first; by then the lead may have this very card.
      !cards.takenBy(chosen, card) &&
      !!live &&
      !live.connectionId &&
      live.path === repo.path
    )
  }
  let took: { chat: Accepted; started: boolean; finished: Promise<void> } | undefined
  const forward = cards.everyLine(
    hqIntakePrompt(
      { ...card, text: chosen.text ?? card.text, route: undefined },
      { projectName: name, note: chosen.note ?? '' }
    ),
    chosen,
    card
  )
  const placed = await placeWithProjectLead({
    runtime,
    store,
    card,
    admission,
    project: { repoId: repo.id, name },
    review: false,
    owner: {
      prompt: forward,
      carried: cards.carried(),
      // Why not with a note or edited text: those words are new to the lead.
      has: (chat) =>
        !chosen.note?.trim() && chosen.text === undefined && cards.has(chosen, card, chat)
    },
    bind: (chat, started) => {
      const finished = cards.finish(started ? 'start' : 'send', chosen, card, chat, admission)
      took = { chat, started, finished }
    },
    requireCurrent: () => {
      try {
        for (const one of [admission, ...others]) {
          requireCurrentRoute(one, current)
        }
      } catch {
        throw new HqRouterStopError('changed')
      }
    }
  })
  if ('pending' in placed) {
    return waiting(placed.sessionId)
  }
  if ('held' in placed) {
    return hqSendToProjectStop('lead-permission')
  }
  if ('refused' in placed) {
    const already = cards.takenBy(chosen, card)
    if (already) {
      return { ok: true, sessionId: already, started: false }
    }
    if (placed.refused === 'rejected') {
      cards.returned(card)
    }
    return hqSendToProjectStop(cards.current(chosen) ? placed.refused : 'gone')
  }
  try {
    runtime.pulseRouter().logProjectChoice(hqRouterLogKey(card), page.slug, Date.now())
  } catch (error) {
    console.warn('[hq-router] the chosen project was not logged:', error)
  }
  if (!took) {
    await cards.closeHad(chosen, placed.sessionId)
    return { ok: true, sessionId: placed.sessionId, started: false }
  }
  const { chat, started, finished } = took
  await finished
  await cards.close(chosen, card, chat.sessionId)
  return {
    ok: true,
    sessionId: chat.sessionId,
    started,
    ...(chat.tabId ? { tabId: chat.tabId } : {})
  }
}
