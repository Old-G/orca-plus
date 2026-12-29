// The owner's press on a project: its open lead gets the card, a project without one gets a chat that leads it.
// The window and the phone reach it through hq-card-to-project; the card's own state stays with register-hq-slack-intake.
import { hqIntakePrompt, type HqIntake, type HqIntakeSelection } from '../../shared/hq-slack-intake'
import {
  HQ_SEND_ON_ITS_WAY,
  HQ_SENT_IN_PART,
  hqSendToProjectStop,
  type HqProjectSelection,
  type HqSendToProjectResult,
  type HqSendToProjectStop
} from '../../shared/hq-send-to-project'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterLogKey } from './hq-intake-close-route'
import { openLeadsOf } from './hq-open-leads'
import type { intakeTurn } from './hq-intake-turn'
import {
  guardedIntake,
  hqRouterAdmission,
  requireCurrentRoute,
  type RouterAdmission
} from './hq-router-guard'
import { placeWithProjectLead } from './hq-router-project-lead'
import { stillPressed, type SendPresses } from './hq-send-presses'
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
  ) => Promise<{ state: string; sessionId?: string; unpaired?: true } | null | undefined>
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
    admission: Pick<RouterAdmission, 'scope'>
  ) => Promise<void>
  /** Whether the router already gave this chat every message of the card. */
  has: (chosen: HqIntakeSelection, card: HqIntake, chat: string) => boolean
  /** Closes a card the router's own send had already brought to the chat. */
  closeHad: (chosen: HqIntakeSelection, chat: string) => Promise<void>
  /** Closes the card its chat has whole; one it has only a part of stays open. */
  close: (chosen: HqIntakeSelection, card: HqIntake, chat: string) => Promise<void>
  returned: (card: HqIntake) => void
  /** The card with its whole Slack thread as the text; the card itself when there is none to read. */
  thread: (card: HqIntake) => Promise<HqIntake>
  /** The rows the card stands for, by id: asked before the send, while the card is as he pressed it. */
  rows: (chosen: HqIntakeSelection) => string[]
  rowState: (id: string) => 'open' | 'sent' | 'closed'
  /** One project's part of a card sent to several: what its lead is told of the rest. */
  mark?: string
  /** Who asked for this send: a phone may be unpaired by the time a chat takes it. */
  presses?: SendPresses
  /** That part's words as they were at the first press: a repeat brings the same. */
  prompt?: string
}

/** A lead whose tab is still opening gets this long; nothing has been sent by then. */
const OPENING_TRIES = 30
const OPENING_STEP_MS = 2000

export const isSelection = (raw: unknown): raw is HqProjectSelection => {
  if (!raw || typeof raw !== 'object') {
    return false
  }
  const { id, refId, note, text, check, lead } = raw as Record<string, unknown>
  return (
    typeof id === 'string' &&
    typeof refId === 'string' &&
    (note === undefined || typeof note === 'string') &&
    (text === undefined || typeof text === 'string') &&
    (lead === undefined || (typeof lead === 'string' && !!lead)) &&
    (check === undefined || check === true)
  )
}

type Project = {
  slug: string
  name: string
  repoId: string
  admission: RouterAdmission
  others: RouterAdmission[]
  current: () => boolean
}

export const ledProject = ({ repoId, name, admission }: Project) => ({
  repoId,
  project: name,
  room: admission.room
})

export const cardStop = (
  cards: SendToProjectCard,
  chosen: HqIntakeSelection,
  card: HqIntake | null
) => (cards.legacy(chosen) || (card && !guardedIntake(card)) ? 'unsupported' : card ? null : 'gone')

/** Whether this card may go to this project: the same answer for the send and for the hint before it. */
export async function projectFor(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard,
  slug: string,
  chosen: HqIntakeSelection,
  card: HqIntake
): Promise<Project | HqSendToProjectStop> {
  const path = () => store.getSettings().hqPath
  const hqPath = path()
  const pages = hqPath ? await listHqProjectPages(hqPath).catch(() => []) : []
  const wanted = slug.toLowerCase()
  const page = pages.find((one) => one.slug.toLowerCase() === wanted)
  if (!page) {
    return 'no-project'
  }
  const repo = store.getRepo(page.repoId)
  if (!repo) {
    return 'no-workspace'
  }
  if (repo.connectionId) {
    return 'remote'
  }
  if (repo.path === hqPath) {
    return 'hq'
  }
  const admit = (one: HqIntake) =>
    hqRouterAdmission(runtime, path, one, 'manual-start', undefined, repo.id, true)
  const admission = await admit(card)
  const others = admission && (await cards.others(chosen, admit))
  const name = admission?.source.projectOfRepo.get(repo.id)
  if (!cards.current(chosen)) {
    return 'gone'
  }
  if (!admission || !others || !name || name.toLowerCase() !== wanted) {
    // Why: allowed without this project, the message has a room, and it is another one.
    const elsewhere =
      !admission &&
      (await hqRouterAdmission(runtime, path, card, 'manual-start', undefined, null, true))
    return elsewhere ? 'other-room' : 'unverified'
  }
  const current = () => {
    const live = store.getRepo(repo.id)
    return !!live && !live.connectionId && live.path === repo.path
  }
  return { slug: page.slug, name, repoId: repo.id, admission, others, current }
}

/** The words a project's lead gets: the thread whole and every line of the card, or his edited text. */
export async function projectPrompt(
  cards: SendToProjectCard,
  name: string,
  chosen: HqProjectSelection,
  card: HqIntake
): Promise<string> {
  const whole =
    chosen.text === undefined ? await cards.thread(card) : { ...card, text: chosen.text }
  const note = [chosen.note?.trim(), cards.mark].filter(Boolean).join('\n')
  return cards.everyLine(
    hqIntakePrompt({ ...whole, route: undefined }, { projectName: name, note }),
    chosen,
    card
  )
}

export async function sendToProject(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard,
  slug: string,
  chosen: HqProjectSelection,
  /** Told once this very press gave a chat its words; an answer without it is about an earlier send. */
  submitted: () => void
): Promise<HqSendToProjectResult> {
  const card = cards.current(chosen)
  const stop = cardStop(cards, chosen, card)
  if (stop || !card) {
    return hqSendToProjectStop(stop ?? 'gone')
  }
  const rows = cards.rows(chosen)
  /** By what is really open: a row may fail to close, or hold words the chat never got. */
  const taken = (chat: { sessionId: string; tabId?: string }, started: boolean, project = slug) => {
    const result = {
      project,
      sessionId: chat.sessionId,
      started,
      ...(chat.tabId ? { tabId: chat.tabId } : {})
    }
    return rows.some((id) => cards.rowState(id) === 'open')
      ? { state: 'partial' as const, ...result, note: HQ_SENT_IN_PART }
      : { state: 'sent' as const, ...result }
  }
  /** An earlier send may have gone to a chat of another project than the one pressed now. */
  const projectOf = (chat?: string) => (chat && runtime.pulseGetSession(chat)?.project) || slug
  const waiting = (chat?: string, project = projectOf(chat)): HqSendToProjectResult => ({
    state: 'waiting',
    project,
    ...(chat ? { waitingFor: chat } : {}),
    note: HQ_SEND_ON_ITS_WAY
  })
  const earlier = await cards.earlier(chosen, card)
  if (earlier !== undefined) {
    if (earlier?.state === 'accepted' && earlier.sessionId) {
      await cards.close(chosen, card, earlier.sessionId)
      return taken({ sessionId: earlier.sessionId }, false, projectOf(earlier.sessionId))
    }
    if (earlier?.state === 'routed') {
      return {
        ...hqSendToProjectStop('routed'),
        ...(earlier.sessionId ? { chat: earlier.sessionId } : {})
      }
    }
    return !earlier
      ? hqSendToProjectStop('no-record')
      : earlier.state === 'refused' || earlier.state === 'rejected'
        ? hqSendToProjectStop(earlier.unpaired ? 'phone-unpaired' : earlier.state)
        : waiting(earlier.sessionId)
  }
  const project = await projectFor(runtime, store, cards, slug, chosen, card)
  if (typeof project === 'string') {
    return hqSendToProjectStop(project)
  }
  const { name, repoId, admission, others } = project
  // Why: a second press waits behind the first; by then the lead may have this very card.
  const current = () => !!cards.current(chosen) && !cards.takenBy(chosen, card) && project.current()
  let took:
    | { chat: Accepted; started: boolean; recovered: boolean; finished: Promise<void> }
    | undefined
  const forward = cards.prompt ?? (await projectPrompt(cards, name, chosen, card))
  const place = () =>
    placeWithProjectLead({
      runtime,
      store,
      card,
      admission,
      project: { repoId, name },
      review: false,
      owner: {
        prompt: forward,
        carried: cards.carried(),
        lead: chosen.lead,
        presses: cards.presses,
        // Why not with a note or edited text: those words are new to the lead.
        has: (chat) =>
          !chosen.note?.trim() && chosen.text === undefined && cards.has(chosen, card, chat)
      },
      bind: (chat, started) => {
        const finished = cards.finish(started ? 'start' : 'send', chosen, card, chat, admission)
        took = { chat, started, recovered: chat.recovered, finished }
      },
      requireCurrent: () => {
        if (cards.presses && !stillPressed(cards.presses)) {
          throw new HqRouterStopError('phone-unpaired')
        }
        try {
          for (const one of [admission, ...others]) {
            requireCurrentRoute(one, current)
          }
        } catch {
          throw new HqRouterStopError('changed')
        }
      }
    })
  let placed = await place()
  for (let left = OPENING_TRIES; left && isOpening(placed); left -= 1) {
    await new Promise((resolve) => setTimeout(resolve, OPENING_STEP_MS))
    placed = await place()
  }
  if ('pending' in placed) {
    if (placed.submitted) {
      submitted()
      return waiting(placed.sessionId, project.slug)
    }
    return waiting(placed.sessionId)
  }
  if ('held' in placed) {
    return hqSendToProjectStop('lead-permission')
  }
  if ('refused' in placed) {
    const already = cards.takenBy(chosen, card)
    if (already) {
      return taken({ sessionId: already }, false, projectOf(already))
    }
    if (placed.refused === 'rejected' || placed.refused === 'phone-unpaired') {
      cards.returned(card)
    }
    const refused = hqSendToProjectStop(cards.current(chosen) ? placed.refused : 'gone')
    if (refused.reason !== 'several-leads' && !(chosen.lead && refused.reason === 'changed')) {
      return refused
    }
    const leads = await openLeadsOf(runtime, store, ledProject(project))
    const left = chosen.lead && leads.every(({ sessionId }) => sessionId !== chosen.lead)
    return { ...(left ? hqSendToProjectStop('not-lead') : refused), project: project.slug, leads }
  }
  // Why nothing below may throw: the chat has the message, and a refusal would have him send it again.
  const recovered = !!took?.recovered
  if (took && !recovered) {
    submitted()
  }
  try {
    if (!recovered) {
      runtime.pulseRouter().logProjectChoice(hqRouterLogKey(card), project.slug, Date.now())
    }
  } catch (error) {
    console.warn('[hq-router] the chosen project was not logged:', error)
  }
  const { chat, started, finished } = took ?? { chat: placed, started: false, finished: undefined }
  try {
    if (finished) {
      await finished
      await cards.close(chosen, card, chat.sessionId)
    } else {
      await cards.closeHad(chosen, chat.sessionId)
    }
  } catch (error) {
    console.warn('[hq-router] a card its lead has was not closed:', error)
  }
  return taken(chat, started, recovered ? projectOf(chat.sessionId) : project.slug)
}

const isOpening = (placed: Awaited<ReturnType<typeof placeWithProjectLead>>): boolean =>
  'refused' in placed && placed.refused === 'lead-opening'
