// Custom build (hq-slack-intake): what the owner's buttons on a «To work» card do in main — keep it
// in Notes with its source (Later), or close it once it went to a chat or was skipped.
import {
  HQ_INTAKE_KIND,
  HQ_INTAKE_NOTE_SOURCE,
  hqIntakeIsNote,
  hqIntakeKey,
  hqIntakeNote,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { hqDmParts } from '../../shared/hq-dm-burst-parts'
import { messageRef, rowsAsShown } from './oge-actions'
import { OGE_FOLDS } from './oge-folds'
import type {
  PulseInboxItem,
  PulsePerson,
  PulseWaiting,
  PulseWaitingInput
} from '../../shared/pulse-types'

export type HqIntakeActionDeps = {
  openItems: () => PulseInboxItem[]
  people: () => PulsePerson[]
  addPerson: (name: string, slackUserId: string) => PulsePerson
  openWaitings: () => PulseWaiting[]
  addWaiting: (input: PulseWaitingInput) => PulseWaiting
  closeWaiting: (id: string, resolution: string) => void
  markRead: (itemId: string) => void
  markDone: (itemId: string, action: string) => void
}

function itemIntake(deps: HqIntakeActionDeps, itemId: string): HqIntake | null {
  const item = deps
    .openItems()
    .find((entry) => entry.id === itemId && entry.kind === HQ_INTAKE_KIND)
  return item ? readHqIntake(item.refId) : null
}

function noteRef(intake: HqIntake): string {
  return `slack:${intake.channel}:${intake.ts}`
}

function savedNote(deps: HqIntakeActionDeps, intake: HqIntake): PulseWaiting | null {
  return (
    deps
      .openWaitings()
      .find(
        (waiting) =>
          waiting.source === HQ_INTAKE_NOTE_SOURCE && waiting.sourceRef === noteRef(intake)
      ) ?? null
  )
}

/** Later: a Notes line on the owner with the whole source; the card stays in the bell until handled. */
export function keepHqIntakeInNotes(
  deps: HqIntakeActionDeps,
  itemId: string,
  choice: { project: string | null; note: string }
): { ok: true } | { ok: false; error: string } {
  const intake = itemIntake(deps, itemId)
  if (!intake) {
    return { ok: false, error: 'This message was already handled.' }
  }
  // Why (T7b): a card made from a Notes line already is that line; keeping it would add it twice.
  if (!hqIntakeIsNote(intake) && !savedNote(deps, intake)) {
    // Why look up first: upserting by Slack id would rename the person Orca+ already knows.
    const person = intake.authorSlackId
      ? (deps.people().find((entry) => entry.slackUserId === intake.authorSlackId) ??
        deps.addPerson(intake.author, intake.authorSlackId))
      : null
    const { title, detail } = hqIntakeNote(intake, choice.note)
    deps.addWaiting({
      direction: 'on-me',
      title,
      detail,
      personId: person?.id ?? null,
      project: choice.project ?? intake.project,
      source: HQ_INTAKE_NOTE_SOURCE,
      sourceRef: noteRef(intake),
      allowDuplicate: true
    })
  }
  deps.markRead(itemId)
  return { ok: true }
}

/** Every message of a row by its link or id: a reply can join a row under the same link. */
const refsOf = (intake: HqIntake): string[] =>
  hqDmParts(intake).flatMap((part) => [
    messageRef(part),
    ...(part.more ?? []).map((ts) => messageRef({ channel: part.channel, ts, permalink: null }))
  ])

/** The line holds this request, also one that has grown since. */
function keeps({ detail }: PulseWaiting, intake: HqIntake): boolean {
  const named = new Set((detail ?? '').split(/[\s()<>]+/))
  const [first = ''] = intake.text.split('\n')
  return refsOf(intake).some((ref) => named.has(ref)) && !!detail?.includes(first)
}

/** Later on a card OGE folded: one line with every row's words; what came after it, a line of its own. */
export function keepFoldedInNotes(
  deps: HqIntakeActionDeps,
  card: { refId: string | null; members: { id: string; refId: string | null }[] },
  read: (id: string) => PulseInboxItem | null,
  choice: { project: string | null; note: string }
): { ok: true } | { ok: false; error: string } {
  const rows = rowsAsShown(card.members, read)
  if (!rows) {
    return { ok: false, error: 'The request changed. Check the updated card before acting.' }
  }
  const [head] = rows
  const none = !rows.some(({ intake }) => savedNote(deps, intake))
  const lines = deps
    .openWaitings()
    .flatMap(({ source, detail }) => (source === HQ_INTAKE_NOTE_SOURCE ? [`${detail}\n`] : []))
  // Both the refs and the words: the line may be older than the row, and equal words may be another message.
  const covered = (intake: HqIntake): boolean =>
    lines.some(
      (line) =>
        line.includes(`\n${intake.text}\n`) && refsOf(intake).every((ref) => line.includes(ref))
    )
  const open = deps.openItems()
  const seen = open.map((item) => (item.id === head.id ? { ...item, refId: card.refId } : item))
  for (const row of none ? [head] : rows.filter(({ intake }) => !covered(intake))) {
    const refs = (none ? rows : [row]).flatMap(({ intake }) => refsOf(intake))
    const result = keepHqIntakeInNotes(
      {
        ...deps,
        openItems: () => (none ? seen : open),
        // Why none: a line this row already has is older than its words.
        openWaitings: () => [],
        addWaiting: (line) => {
          const detail = line.detail ?? ''
          const more = refs.filter((ref) => !detail.includes(ref))
          return deps.addWaiting({ ...line, detail: [detail, ...more].join('\n') })
        }
      },
      row.id,
      choice
    )
    if (!result.ok) {
      return result
    }
  }
  for (const row of rows) {
    deps.markRead(row.id)
  }
  return { ok: true }
}

/** Sent to a chat or skipped: the card closes, and so does its Notes line. */
export function closeHqIntake(
  deps: HqIntakeActionDeps,
  itemId: string,
  outcome: { action: 'sent' | 'skipped'; resolution: string }
): void {
  const intake = itemIntake(deps, itemId)
  // Why (T7b): the card of a Notes line goes with the line only once it went to a chat; skipped, the
  // line stays in Notes and the card is not raised again.
  if (intake && hqIntakeIsNote(intake)) {
    deps.markDone(itemId, outcome.action)
    if (outcome.action === 'sent' && deps.openWaitings().some((entry) => entry.id === intake.ts)) {
      deps.closeWaiting(intake.ts, outcome.resolution)
    }
    return
  }
  const own = intake && !OGE_FOLDS ? savedNote(deps, intake) : null
  deps.markDone(itemId, outcome.action)
  // Why: a message edited during its send keeps the card open, and its Notes line with it.
  if (deps.openItems().some((item) => item.id === itemId)) {
    return
  }
  if (own) {
    deps.closeWaiting(own.id, outcome.resolution)
  }
  if (intake && OGE_FOLDS) {
    // Why (oge-actions): one line may keep several requests; it closes with the last of them still open.
    const others = deps.openItems().flatMap((item) => {
      const other =
        item.id !== itemId && item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
      return other && !hqIntakeIsNote(other) ? [other] : []
    })
    for (const note of deps.openWaitings()) {
      if (
        note.source === HQ_INTAKE_NOTE_SOURCE &&
        (note.sourceRef === noteRef(intake) || keeps(note, intake)) &&
        !others.some((other) => keeps(note, other))
      ) {
        deps.closeWaiting(note.id, outcome.resolution)
      }
    }
  }
}

/** The bell item a Notes line kept by Later belongs to. */
export function hqIntakeItemForNote(
  items: readonly PulseInboxItem[],
  sourceRef: string
): PulseInboxItem | null {
  const match = /^slack:([A-Z0-9]+):(\d+\.\d+)$/.exec(sourceRef)
  if (!match) {
    return null
  }
  const key = hqIntakeKey({ channel: match[1], ts: match[2] })
  return items.find((item) => item.dedupeKey === key) ?? null
}
