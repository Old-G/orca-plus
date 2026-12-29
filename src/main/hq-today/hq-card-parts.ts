// The owner's one press sends a card whole to several projects. Each part goes by the rules of the single
// send (hq-send-to-project); what has gone is on record, so a repeat or a restart sends only what has not.
import {
  HQ_CARD_PARTS_MAX,
  HQ_PART_CUT,
  HQ_SEND_ON_ITS_WAY,
  hqSendToProjectStop,
  type HqCardPart,
  type HqCardParts,
  type HqSendToProjectsResult
} from '../../shared/hq-send-to-project'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { CardPart } from '../orca-plus/pulse/pulse-card-parts'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  carriedBy,
  markOf,
  pressedLines,
  saidIn,
  type Split,
  type Words
} from './hq-card-part-words'
import { checkOwnerDelivery } from './hq-intake-delivery'
import type { OwnerPress } from '../runtime/rpc/callers/rpc-caller-owner'
import { pressOf } from './hq-card-to-project'
import { joinPress, joinTurn, type SendPresses } from './hq-send-presses'
import { canLaunchIntake, showTurnBadges } from './hq-intake-turn'
import {
  cardStop,
  isSelection,
  projectFor,
  projectPrompt,
  sendToProject,
  type SendToProjectCard
} from './hq-send-to-project'

/** Opening a lead may take longer; the parts still on their way are then asked about. */
const ANSWER_MS = 12_000
const NOT_SENT = 'Not sent yet.'

type Chosen = Parameters<typeof sendToProject>[4]
type Stop = Pick<Extract<HqCardPart, { state: 'stopped' }>, 'error' | 'leads'>
type Sent = Extract<HqCardParts, { state: 'sent' }>

const refused = (error: string) => ({ state: 'refused' as const, error })

function slugsOf(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.every((one) => typeof one === 'string' && one)) {
    return null
  }
  const slugs = [...new Set(raw.map((one: string) => one.toLowerCase()))]
  return slugs.length > 0 && slugs.length <= HQ_CARD_PARTS_MAX ? slugs : null
}

export function cardPartsActions(
  runtime: OrcaRuntimeService,
  store: Store,
  cards: SendToProjectCard
) {
  const records = () => runtime.pulseIntake().parts
  const running = new Map<string, { done: Promise<void>; presses: SendPresses }>()
  const settling = new Map<string, Promise<Sent | null>>()
  const jobOf = ({ operation }: Split, { slug }: CardPart) => `${operation}\0${slug}`

  const read = (chosen: Chosen) => {
    const card = cards.current(chosen)
    const split = card && records().of(card)
    return split ? { split, card: pressedLines(card, split) } : null
  }
  const turnOf = (card: HqIntake, part: CardPart) =>
    runtime.pulseIntake().turns.lookup({ ...card, splitPart: part.slug })
  const inFlight = (card: HqIntake, split: Split, part: CardPart): boolean =>
    running.has(jobOf(split, part)) || !!turnOf(card, part)

  const view = (chosen: Chosen): HqCardParts | null => {
    const found = read(chosen)
    return (
      found && {
        state: 'parts',
        parts: found.split.parts.map((part): HqCardPart => {
          const { slug, name, chat, stop } = part
          if (chat || inFlight(found.card, found.split, part)) {
            return { slug, name, state: chat ? 'sent' : 'waiting' }
          }
          const why: Stop = stop ? JSON.parse(stop) : { error: NOT_SENT }
          return { slug, name, state: 'stopped', ...why }
        })
      }
    )
  }

  /** Once every project has it, closes the card, or frees one that says something else by now. */
  const settle = async (chosen: Chosen): Promise<Sent | null> => {
    const found = read(chosen)
    const parts = found?.split.parts ?? []
    if (!found || !parts.length || parts.some(({ chat }) => !chat)) {
      return null
    }
    const { operation } = found.split
    const sent: Sent = { state: 'sent', names: parts.map(({ name }) => name) }
    const { said }: Words = JSON.parse(parts[0].words)
    if (Object.entries(saidIn(found.card)).some(([ts, words]) => said[ts] !== words)) {
      records().release(found.card)
      showTurnBadges(runtime, found.card)
      return { ...sent, edited: true }
    }
    const work = async (): Promise<Sent | null> => {
      const rows = cards.rows(chosen)
      // The thread stays with the first project's lead.
      const first = parts.find(({ scope }) => scope)
      const chat = (first ?? parts[0]).chat!
      try {
        if (first?.scope) {
          const taken = { admitted: found.card, sessionId: chat }
          await cards.finish('send', chosen, found.card, taken, { scope: first.scope })
          await cards.close(chosen, found.card, chat)
        } else {
          await cards.closeHad(chosen, chat)
        }
      } catch (error) {
        console.warn('[hq-router] a card its projects have was not closed:', error)
      }
      return rows.every((id) => cards.rowState(id) !== 'open') ? sent : null
    }
    const job = settling.get(operation) ?? work().finally(() => settling.delete(operation))
    settling.set(operation, job)
    return job
  }

  const sendPart = async (
    chosen: Chosen,
    found: { card: HqIntake; split: Split },
    part: CardPart,
    presses: SendPresses
  ) => {
    const { split } = found
    const { operation } = split
    const { slug } = part
    const mine = () => {
      const now = read(chosen)
      return now?.split.operation === operation ? now : null
    }
    const chatOf = () => mine()?.split.parts.find((one) => one.slug === slug)?.chat ?? null
    const rest = split.parts.filter((one) => one !== part).map(({ name }) => name)
    const { mark, prompt, said: _said, ...words }: Words = JSON.parse(part.words)
    const result = await sendToProject(
      runtime,
      store,
      {
        ...cards,
        presses,
        current: () => {
          const now = mine()
          return now && { ...now.card, splitPart: slug }
        },
        takenBy: chatOf,
        earlier: async () => {
          const chat = chatOf()
          return chat ? { state: 'accepted', sessionId: chat } : undefined
        },
        carried: () => carriedBy(part),
        // The turn itself records its chat, and the card closes once every part has one.
        finish: async () => {},
        close: async () => {},
        closeHad: async (_one, chat) => records().had(operation, slug, chat),
        returned: () => {},
        rows: () => [],
        // Why again: a project left out since the first press got nothing.
        prompt: prompt.replace(mark, () => markOf(part.name, rest))
      },
      slug,
      { id: chosen.id, refId: chosen.refId, ...words, lead: chosen.lead },
      () => {}
    ).catch((error: unknown) => {
      console.warn('[hq-router] a part of a card was not sent:', error)
      return hqSendToProjectStop('error')
    })
    if (result.state === 'refused') {
      const { error, leads } = result
      records().stop(operation, slug, JSON.stringify({ error, leads } satisfies Stop))
    }
  }

  /** Every project is checked before the first part goes; what is wrong, or null once the card is held. */
  const begin = async (slugs: string[], chosen: Chosen, card: HqIntake): Promise<string | null> => {
    if (slugs.length < 2) {
      return 'Pick two or three projects.'
    }
    const found = await Promise.all(
      slugs.map((slug) => projectFor(runtime, store, cards, slug, chosen, card))
    )
    const projects: Exclude<(typeof found)[number], string>[] = []
    for (const [index, project] of found.entries()) {
      if (typeof project === 'string') {
        return `${slugs[index]}: ${hqSendToProjectStop(project).error}`
      }
      projects.push(project)
    }
    // Why once for all: a retry must not bring what was said in the thread since.
    const thread = chosen.text === undefined ? cards.thread(card) : null
    const said = saidIn(card)
    const parts = await Promise.all(
      projects.map(async ({ slug, name }, at) => {
        const rest = projects.filter((_one, other) => other !== at).map((one) => one.name)
        const mark = markOf(name, rest)
        const own = { ...cards, mark, thread: async (one: HqIntake) => (await thread) ?? one }
        const prompt = await projectPrompt(own, name, chosen, card)
        const words: Words = {
          note: chosen.note,
          text: chosen.text,
          mark,
          prompt,
          said
        }
        return { slug, name, words: JSON.stringify(words) }
      })
    )
    const live = cards.current(chosen)
    if (!live) {
      return hqSendToProjectStop('gone').error
    }
    if (records().of(live)) {
      return null
    }
    if (
      live.sent ||
      live.taken ||
      cards.takenBy(chosen, live) ||
      !canLaunchIntake(runtime, live) ||
      !records().begin(live, parts)
    ) {
      return HQ_SEND_ON_ITS_WAY
    }
    showTurnBadges(runtime, live)
    return null
  }

  const check = async (raw: unknown): Promise<HqCardParts | null> => {
    if (!isSelection(raw)) {
      return null
    }
    const found = read(raw)
    if (!found) {
      // The last part may have closed the card between two looks.
      return cards.rowState(raw.id) === 'sent' ? { state: 'sent' } : null
    }
    const { card, split } = found
    await Promise.all(
      split.parts.map(async (part) => {
        const one = { ...card, splitPart: part.slug }
        if (part.chat || running.has(jobOf(split, part)) || !inFlight(card, split, part)) {
          return
        }
        const carried = carriedBy(part)
        const result = await checkOwnerDelivery(runtime, one, undefined, undefined, carried)
        if (result?.state === 'rejected') {
          const why = 'unpaired' in result ? 'phone-unpaired' : 'rejected'
          const error = 'cut' in result ? HQ_PART_CUT : hqSendToProjectStop(why).error
          records().stop(split.operation, part.slug, JSON.stringify({ error } satisfies Stop))
        }
      })
    )
    return (await settle(raw)) ?? view(raw)
  }

  return {
    check,
    /** `press`: asked again whether it still counts as each lead takes its part. */
    send: async (
      rawSlugs: unknown,
      chosen: unknown,
      press: OwnerPress
    ): Promise<HqSendToProjectsResult> => {
      const slugs = slugsOf(rawSlugs)
      const card = isSelection(chosen) ? cards.current(chosen) : null
      if (!isSelection(chosen) || !slugs) {
        return refused(hqSendToProjectStop('gone').error)
      }
      const stop = cardStop(cards, chosen, card)
      if (stop || !card) {
        return refused(hqSendToProjectStop(stop ?? 'gone').error)
      }
      const wrong = records().of(card) ? null : await begin(slugs, chosen, card)
      const found = wrong ? null : read(chosen)
      if (!found) {
        return refused(wrong ?? hqSendToProjectStop('gone').error)
      }
      const { split } = found
      // Why not the ones it is out to alone: he would take the other for sent as well.
      if (slugs.some((slug) => split.parts.every((part) => part.slug.toLowerCase() !== slug))) {
        const names = split.parts.map(({ name }) => name).join(', ')
        return refused(
          `Another press chose: ${names}. This one sent nothing; the card shows who has it.`
        )
      }
      const jobs = split.parts
        .filter((part) => slugs.includes(part.slug.toLowerCase()) && !part.chat)
        .map((part) => {
          const key = jobOf(split, part)
          const presses = { what: pressOf(part.slug, chosen), by: [press] }
          const prior = running.get(key)
          if (prior) {
            joinPress(prior.presses, presses)
            return prior.done
          }
          const turn = turnOf(found.card, part)
          if (turn) {
            joinTurn(runtime.pulseIntake().turns, turn.operation, presses)
            return undefined
          }
          const done = sendPart(chosen, found, part, presses).finally(() => running.delete(key))
          running.set(key, { done, presses })
          return done
        })
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(resolve, ANSWER_MS, null)
      })
      const closed = await Promise.race([
        Promise.all(jobs).then(() => settle(chosen)),
        late
      ]).finally(() => clearTimeout(timer))
      return closed ?? view(chosen) ?? refused(hqSendToProjectStop('gone').error)
    },
    leave: async (slug: unknown, chosen: unknown): Promise<HqCardParts | null> => {
      const found = isSelection(chosen) ? read(chosen) : null
      const part = found?.split.parts.find((one) => one.slug === slug)
      if (found && part && !part.chat && !inFlight(found.card, found.split, part)) {
        records().leave(found.card, found.split.operation, part.slug)
        showTurnBadges(runtime, found.card)
      }
      return check(chosen)
    }
  }
}
