// Custom build (oge-actions): a press on a card OGE's view folded acts on every row the owner saw in it.
// Main remembers what it showed, so the window and the phone need not name the rows and cannot invent them.
import { sameHqIntakeContent } from '../../shared/hq-intake-content'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { HQ_INTAKE_KIND, quotable, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { hqDmParts } from '../../shared/hq-dm-burst-parts'
import type { OgeCardEngine } from '../../shared/oge-answer'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { RouterEngineEntry } from '../orca-plus/pulse/pulse-router-engine-log'
import { protectIncoming } from './hq-incoming-hold'
import { hqRouterLogKey } from './hq-intake-close-route'
import { ogeAnswerForLog, ogeAnswerNow } from './oge-view-source'

const KEPT = 300

export type ShownCard = OgeCardEngine & { refId: string | null; route: string | null }
export type ShownRow = { id: string; refId: string | null; intake: HqIntake }
type ReadItem = (id: string) => PulseInboxItem | null

const byRef = new Map<string, ShownCard>()
const latest = new Map<string, ShownCard>()

function keep(map: Map<string, ShownCard>, key: string, card: ShownCard): void {
  map.delete(key)
  map.set(key, card)
  if (map.size > KEPT) {
    map.delete(map.keys().next().value!)
  }
}

/** Every read the owner's screens draw from passes here; the push count does not: nobody sees its rows. */
export function rememberShown(rows: readonly PulseInboxItem[]): void {
  for (const { id, kind, refId, engine } of rows) {
    const key = `${id}\0${refId}`
    if (engine) {
      const card = { ...engine, refId, route: readHqIntake(refId)?.route?.target ?? null }
      keep(byRef, key, card)
      keep(latest, id, card)
    } else if (kind === HQ_INTAKE_KIND) {
      byRef.delete(key)
      latest.delete(id)
    }
  }
}

/** Without `refId`: the card as last shown. Null: the row itself, as the old router draws it. */
export function shownCard(id: string, refId?: string | null): ShownCard | null {
  return (refId ? byRef.get(`${id}\0${refId}`) : latest.get(id)) ?? null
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

/** A folded card pressed after a restart: its rows are forgotten, and the row alone is not what was seen. */
export function shownMoreThanRow(item: PulseInboxItem | null, refId: string | null): boolean {
  const row = readHqIntake(item?.refId ?? null)
  const seen = readHqIntake(refId)
  if (!ogeAnswerNow() || !row || !seen) {
    return false
  }
  const known = new Set(messageIds(row))
  return messageIds(seen).some((ts) => !known.has(ts))
}

/** The page may put the head's thread in place of the card's words; rows of other threads are put back. */
export function withEveryLine(prompt: string, card: HqIntake, rows: readonly ShownRow[]): string {
  if (rows.length < 2 || prompt.includes(quotable(card.text))) {
    return prompt
  }
  const lines = prompt.split('\n')
  const said = new Set(lines)
  const missing = rows
    .flatMap(({ intake }) => hqDmParts(intake))
    .filter(
      ({ author, text }) =>
        text && !said.has(quotable(`${author}: ${text.replace(/\s+/g, ' ').trim()}`))
    )
    .map(({ author, text }) => `${author}: ${text}`)
  if (missing.length === 0) {
    return prompt
  }
  const added = quotable(['The other messages of this request:', ...missing].join('\n'))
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
