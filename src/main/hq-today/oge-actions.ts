// Custom build (oge-actions): a press on a card OGE's view folded acts on every row the owner saw in it.
// Main remembers what it showed, so the window and the phone need not name the rows and cannot invent them.
import { sameHqIntakeContent } from '../../shared/hq-intake-content'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import {
  HQ_INTAKE_KIND,
  HQ_THREAD_QUOTE_HEAD,
  quotable,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqIsExternalChannel } from '../../shared/hq-intake-external'
import { hqDmParts, hqHasJoined } from '../../shared/hq-dm-burst-parts'
import type { OgeCardEngine } from '../../shared/oge-answer'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { RouterEngineEntry } from '../orca-plus/pulse/pulse-router-engine-log'
import { protectIncoming } from './hq-incoming-hold'
import { hqRouterLogKey } from './hq-intake-close-route'
import { OGE_KEEP_NEW_REASON } from './oge-routing-policy'
import { ogePolicyDecision } from './oge-view'
import { ogeAnswerForLog, ogeAnswerNow, ogeViewPolicyNow, ogeViewWasOn } from './oge-view-source'

const KEPT = 300

export type ShownCard = OgeCardEngine & {
  refId: string | null
  route: string | null
  policy?: ReturnType<typeof ogePolicyDecision>
}
export type ShownRow = { id: string; refId: string | null; intake: HqIntake }
type ReadItem = (id: string) => PulseInboxItem | null

const byRef = new Map<string, ShownCard>()

/** Every read the owner's screens draw from passes here; the push count does not: nobody sees its rows. */
export function rememberShown(rows: readonly PulseInboxItem[]): void {
  for (const row of rows) {
    const { id, kind, refId, engine } = row
    const key = `${id}\0${refId}`
    if (engine) {
      byRef.delete(key)
      byRef.set(key, {
        ...engine,
        refId,
        route: readHqIntake(refId)?.route?.target ?? null,
        policy: ogePolicyDecision(row)
      })
      if (byRef.size > KEPT) {
        byRef.delete(byRef.keys().next().value!)
      }
    } else if (kind === HQ_INTAKE_KIND) {
      byRef.delete(key)
    }
  }
}

/** `refId`: of the card the owner pressed; a screen may be older than the last read. Null: the row itself. */
export function shownCard(id: string, refId: string | null | undefined): ShownCard | null {
  return byRef.get(`${id}\0${refId}`) ?? null
}

/** The rows the card stood for; null when any of them is closed, on review or says something else now. */
export function rowsAsShown(
  members: OgeCardEngine['members'],
  read: ReadItem,
  skipping = false
): ShownRow[] | null {
  const rows = members.flatMap(({ id, refId }): ShownRow[] => {
    const item = read(id)
    const intake = readHqIntake(refId)
    return item?.doneAt === null &&
      intake &&
      // Why (T8): a skip sends nothing, so a hold on the message does not stop it.
      !(skipping ? isIncomingReview(item) : protectIncoming(item)) &&
      sameHqIntakeContent(item.refId, refId)
      ? [{ id, refId, intake }]
      : []
  })
  return rows.length === members.length ? rows : null
}

export const messageIds = (card: Pick<HqIntake, 'ts' | 'more'>): string[] => [
  card.ts,
  ...(card.more ?? [])
]

const said = (card: HqIntake): string => JSON.stringify([messageIds(card), card.text])

/** Once OGE's view was on, or for a card lines join by meaning (hq-one-case): the row no longer says what the card pressed did — it grew, or a restart forgot the fold. */
export function rowMovedOn(item: PulseInboxItem | null, refId: string | null | undefined): boolean {
  const row = readHqIntake(item?.refId ?? null)
  if (!item || !row || !refId || (!ogeViewWasOn() && !hqHasJoined(row))) {
    return false
  }
  const drawn = shownCard(item.id, refId)?.members.find(({ id }) => id === item.id)
  const seen = readHqIntake(drawn?.refId ?? refId)
  return !seen || said(row) !== said(seen)
}

/** An open card lines join by meaning, pressed by a caller that does not say which words were on it. */
export function rowUnnamed(item: PulseInboxItem | null, refId: string | null | undefined): boolean {
  const row = refId || item?.doneAt !== null ? null : readHqIntake(item.refId)
  return !!row && hqHasJoined(row)
}

/** Where a message is, for a reader and to know it again: two people's or two threads' words can be equal. */
export const messageRef = (part: Pick<HqIntake, 'permalink' | 'channel' | 'ts'>): string =>
  part.permalink ?? `slack:${part.channel}:${part.ts}`

/** The page may put the head's thread, cut to its last lines, in place of the card's words: then every row
 *  is named whole. */
export function withEveryLine(prompt: string, card: HqIntake, rows: readonly ShownRow[]): string {
  // Why: hqCardFromThread already chose each message's source; the saved rows beside it bring old words back.
  if (prompt.includes(`\n${HQ_THREAD_QUOTE_HEAD}\n"""\n`)) {
    return prompt
  }
  const whole = prompt.includes(quotable(card.text))
  if (rows.length < 2) {
    // Why (hq-one-case): a line that joined from another place is not in the thread of the first.
    const away = hqDmParts(card).filter(
      (part) => part.joined && (part.threadTs ?? null) !== (card.threadTs ?? null)
    )
    return whole || !away.length ? prompt : quoteInto(prompt, wholeLines(away))
  }
  // Why not looked up by its words in the thread: an equal answer there may be another message.
  const named = namedIn(prompt)
  const missing = rows.filter(
    ({ intake }) =>
      !whole ||
      // Why by the link: a comment has no thread its chat could read the others from.
      (hqIsExternalChannel(intake.channel)
        ? !named.has(messageRef(intake))
        : intake.threadTs !== rows[0].intake.threadTs)
  )
  if (missing.length === 0) {
    return prompt
  }
  return quoteInto(prompt, wholeLines(missing.flatMap(({ intake }) => hqDmParts(intake))))
}

const wholeLines = (parts: readonly HqIntake[]): string[] => [
  'The messages of this request, whole:',
  ...parts.flatMap((part) => [`${part.author}: ${part.text}`, `(${messageRef(part)})`])
]

/** The owner edited the words, so they stay his; the comments that close with them are still named. */
export function withEveryLink(prompt: string, rows: readonly ShownRow[]): string {
  const named = namedIn(prompt)
  const links = rows.flatMap(({ intake }) =>
    hqIsExternalChannel(intake.channel) && !named.has(messageRef(intake))
      ? [`(${messageRef(intake)})`]
      : []
  )
  return rows.length < 2 || links.length === 0
    ? prompt
    : quoteInto(prompt, ['The comments of this request:', ...links])
}

const namedIn = (prompt: string): Set<string> => new Set(prompt.split(/[\s()<>]+/))

function quoteInto(prompt: string, said: string[]): string {
  const lines = prompt.split('\n')
  const added = quotable(said.join('\n'))
  // Inside the quote: it is someone else's text, and the source lines are read up to the last quote.
  const end = lines.lastIndexOf('"""')
  return end === -1
    ? `${prompt}\n"""\n${added}\n"""`
    : [...lines.slice(0, end), added, ...lines.slice(end)].join('\n')
}

/** `item`: the row as saved, before the action. */
export async function engineEntry(input: {
  item: PulseInboxItem
  shown: ShownCard | null
  action: RouterEngineEntry['action']
  chosen: string | null
}): Promise<RouterEngineEntry | null> {
  const { item, shown, action, chosen } = input
  const intake = readHqIntake(item.refId)
  if (!intake) {
    return null
  }
  const at = Date.now()
  const answer = ogeAnswerNow()
  const known = shown ? null : await ogeAnswerForLog()
  const hint = shown ?? (known?.ok ? known.hints[item.id] : undefined)
  const orcaTarget = intake.route?.target ?? null
  const foldSize = shown?.members.length ?? 1
  const byOge = !!shown && (foldSize > 1 || shown.route !== orcaTarget)
  const fallbackWhy = (): string | null => {
    if (
      shown?.policy &&
      !byOge &&
      item.doneAt === null &&
      shown.policy.revision === ogeViewPolicyNow(at)?.revision &&
      shown.policy.createdAt === item.createdAt &&
      shown.members.some(({ id, refId }) => id === item.id && refId === item.refId)
    ) {
      return OGE_KEEP_NEW_REASON
    }
    if (byOge || !answer) {
      return null
    }
    if (!answer.ok) {
      return answer.why
    }
    if (!hint?.chat || hint.trust === 'sort') {
      return hint?.trust === 'sort' ? 'sort' : 'no-answer'
    }
    return hint.chat === orcaTarget ? null : 'not-shown'
  }
  return {
    key: hqRouterLogKey(intake),
    at,
    engine: byOge ? 'oge' : 'orca',
    fallbackWhy: fallbackWhy(),
    orcaTarget,
    ogeTarget: hint?.chat ?? null,
    ogeTrust: hint?.trust ?? null,
    foldSize,
    action,
    chosen
  }
}

/** Never throws: the owner's action is done by then. */
export function logEngineAction(
  write: (entry: RouterEngineEntry) => void,
  input: Parameters<typeof engineEntry>[0]
): void {
  void engineEntry(input)
    .then((entry) => entry && write(entry))
    .catch((error: unknown) => console.warn('[oge-actions] who decided is not logged:', error))
}
