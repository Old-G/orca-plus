// Custom build (hq-plus-views): the Mac's Approve card on the phone — the shared view with the phone's controls,
// what one press may send, and «Tell agent».
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's card.
import { useEffect, useState, type Ref } from 'react'
import { hqSpaceWrongChannel, type HqSpace } from '../../../src/shared/hq-spaces'
import {
  HqPlusApproveDecision,
  type HqPlusApprovePicked
} from '../../../src/shared/hq-plus-views/HqPlusApproveDecision'
import {
  HqPlusApprovePhoneButton,
  HqPlusApprovePhoneCard,
  HqPlusApprovePhoneConfirm,
  HqPlusApprovePhoneTell,
  hqPlusApprovePhoneControls
} from '../../../src/shared/hq-plus-views/HqPlusApprovePhone'
import { useStillTap } from '../../../src/shared/hq-plus-views/use-still-tap'
import { MAX_OUTGOING_BODY_LENGTH } from '../../../src/shared/outgoing-approval/outgoing-action'
import {
  outgoingApprovalHeadChannel,
  outgoingApprovalHeadProject,
  outgoingPlaceInPickedThread
} from '../../../src/shared/outgoing-approval/outgoing-approval-bell'
import {
  NO_OUTGOING_APPROVAL_OPTIONS,
  type OutgoingApprovalChoice,
  type OutgoingApprovalOptions
} from '../../../src/shared/outgoing-approval/outgoing-approval-options'
import type { BoardPreview, BoardRequest } from '../../../src/shared/rpc-contract/hq-board-params'
import { HQP_APPROVE_PRESS, type HqpApprovePress } from './hqp-approve-press'
import type { HqpCardHold, HqpDraft } from './hqp-card-hold'
import type { MobileApproveWords } from './mobile-approve-copy'

const NOTE_MAX = 1000
/** The confirmation may come up under the finger: the second tap of a double tap is not an answer. */
const CONFIRM_AFTER_MS = 500

export type HqpApproveReply = Extract<BoardRequest, { kind: 'decide' }>['reply']
type Sent = Extract<HqpApproveReply, { action: 'approve' | 'edit' }>

/** What the phone knows of the message before the Mac's own look at it. */
export type HqpHeldMessage = {
  place: string | null
  title: string
  head: string
  text: string
  unread: boolean
  at: number | null
  canEdit: boolean
}

/** Custom build (agent-permission): what a chat asks the owner itself, not a message held on its way out. */
export type HqpGoAhead = {
  title: string
  only?: { label: string; outcome: 'approved' | 'rejected' }
  /** The refusal beside `only`, when there is one. */
  drop?: string
  said: string | null
  /** The note's words and way; null where there is nobody to tell. True once it is with the chat. */
  tell: { hint: string; to: string; send: (note: string) => Promise<boolean> } | null
}

type Press = { edited: string | undefined; extra: OutgoingApprovalChoice }

function pickedOf(
  draft: HqpDraft,
  preview: BoardPreview | null,
  text: string
): HqPlusApprovePicked {
  const has = <T,>(list: readonly T[] | undefined, is: (item: T) => boolean) => !!list?.some(is)
  return {
    // Why: an edit of a text the agent has changed since would send the old words.
    editing: draft.body === text ? (draft.edit ?? null) : null,
    threadTs: has(preview?.threads, (thread) => thread.ts === draft.threadTs)
      ? (draft.threadTs ?? null)
      : null,
    workId: has(preview?.workOptions?.choices, (work) => work.id === draft.workId)
      ? (draft.workId ?? null)
      : null,
    always: !!draft.always && !!preview?.always
  }
}

/** Only what this look at the message offers; null when it no longer offers what was pressed. */
function sentOf(
  { edited, extra }: Press,
  { threadTs, workId }: HqPlusApprovePicked,
  preview: BoardPreview
): Sent | null {
  // The field is still open and empty; the Mac refuses such a text.
  if (edited !== undefined && !edited.trim()) {
    return null
  }
  if (extra.moveTo && preview.move?.to !== extra.moveTo) {
    return null
  }
  if (extra.always && (!preview.always || threadTs)) {
    return null
  }
  const venue = {
    ...(threadTs ? { threadTs } : {}),
    ...(workId ? { workId } : {}),
    ...(extra.moveTo ? { moveTo: extra.moveTo } : {})
  }
  if (edited !== undefined) {
    return { action: 'edit', text: edited, ...(Object.keys(venue).length ? { choice: venue } : {}) }
  }
  const choice = { ...venue, ...(extra.always ? { always: true as const } : {}) }
  return { action: 'approve', ...(Object.keys(choice).length ? { choice } : {}) }
}

export function MobileApproveDecision({
  preview,
  held,
  hold,
  spaces,
  words,
  dark,
  box,
  busy,
  error,
  hint,
  goAhead,
  press = HQP_APPROVE_PRESS,
  onSend,
  onOpenChat,
  onOpenLink
}: {
  preview: BoardPreview | null
  held: HqpHeldMessage
  hold: Pick<HqpCardHold, 'draft' | 'keep'>
  spaces: readonly HqSpace[]
  words: MobileApproveWords
  dark: boolean
  box: Ref<HTMLDivElement>
  /** On its way, or nothing here can decide it. */
  busy: boolean
  error: string | null
  /** Said when the card has nothing more pressing to say. */
  hint: string | null
  goAhead?: HqpGoAhead
  press?: HqpApprovePress
  /** `note` comes with an answer to a go-ahead request only. */
  onSend: (reply: HqpApproveReply, note?: string) => void
  onOpenChat: (() => void) | null
  onOpenLink: (url: string) => void
}) {
  const [draft, setDraft] = useState<HqpDraft>(hold.draft)
  const [ask, setAsk] = useState<
    (Press & { shown: string; sent: string; label: string; at: number }) | null
  >(null)
  const [seen, setSeen] = useState<string | null>(draft.seen ?? null)
  /** A press was spent on seeing this change. */
  const [noted, setNoted] = useState<string | null>(null)
  const aim = useStillTap()

  const place = goAhead ? null : preview?.place === undefined ? held.place : preview.place
  const head = preview?.title ?? held.head
  const text = preview?.body ?? held.text
  const options: OutgoingApprovalOptions = preview
    ? {
        move: preview.move ?? null,
        threads: preview.threads ?? [],
        work: preview.workOptions ?? null,
        source: preview.source ?? null,
        always: preview.always ?? null
      }
    : NO_OUTGOING_APPROVAL_OPTIONS
  const picked = pickedOf(draft, preview, text)
  const channel = outgoingApprovalHeadChannel(head)
  const wrongSpace = goAhead
    ? null
    : hqSpaceWrongChannel(spaces, outgoingApprovalHeadProject(head), channel)
  // Another message in the same place is another card: a press aimed at the old one is not taken.
  const key = JSON.stringify([!!preview, place, head, text, options.source?.text ?? null])
  // All that is shown and offered; the pass wears out by itself.
  const shown = JSON.stringify({
    ...preview,
    token: null,
    expires: null,
    warned: wrongSpace?.name ?? null
  })
  if (preview && seen === null) {
    setSeen(shown)
  }
  useEffect(() => {
    if (seen !== null) {
      hold.keep({ seen })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen])
  const asking =
    ask &&
    preview &&
    ask.shown === shown &&
    JSON.stringify(sentOf(ask, picked, preview)) === ask.sent
      ? ask
      : null
  // Without its thread the message would go to the whole channel: the owner has to see that first.
  const pickGone =
    !!preview && ((!!draft.threadTs && !picked.threadTs) || (!!draft.workId && !picked.workId))
  const unseen = pickGone || (!!preview && seen !== null && seen !== shown)
  const changed = unseen || noted === shown || (ask !== null && !asking)

  const touch = (): void => {
    setAsk(null)
    setNoted(null)
    setSeen((now) => (preview ? shown : now))
  }
  const keep = (next: HqpDraft): void => {
    // Why not `touch`: typing on is not a look at what changed around the field.
    setAsk(null)
    setDraft((now) => ({ ...now, ...next }))
    hold.keep(next)
  }
  const labelOf = ({ edited, extra }: Press): string => {
    if (extra.moveTo && options.move) {
      return options.move.to === 'clickup'
        ? words.card.moveToTask(options.move.task.id)
        : words.card.moveToSlack
    }
    return edited === undefined ? words.card.approve : words.card.sendEdited
  }
  const note = draft.note ?? ''
  const answer = (reply: HqpApproveReply): void =>
    goAhead ? onSend(reply, note.trim()) : onSend(reply)
  const send = (pressed: Press): void => {
    const reply = preview && sentOf(pressed, picked, preview)
    if (reply && !busy) {
      touch()
      answer(reply)
    }
  }
  const off = busy || !preview
  const tell = (): void => {
    if (off || !note.trim()) {
      return
    }
    if (!goAhead) {
      onSend({ action: 'revise', note: note.trim() })
      return
    }
    void goAhead.tell?.send(note.trim()).then((told) => {
      // Why compared: what was typed while it was on its way is another note.
      if (told && (hold.draft().note ?? '') === note) {
        setDraft((now) => ({ ...now, note: '' }))
        hold.keep({ note: '' })
      }
    })
  }

  const decide = (
    outcome: 'approved' | 'edited' | 'rejected',
    edited?: string,
    extra: OutgoingApprovalChoice = {}
  ): void => {
    if (off) {
      return
    }
    // Why for a request only: its Reject is an answer the chat acts on, so it is aimed like Approve.
    if (goAhead && unseen) {
      touch()
      setNoted(shown)
      return
    }
    if (outcome === 'rejected') {
      touch()
      answer({ action: 'reject' })
      return
    }
    // The first press after a change only says it was seen; the confirmation shows it by itself.
    if (pickGone || (press === 'one' && unseen)) {
      keep({ threadTs: picked.threadTs, workId: picked.workId })
      touch()
      setNoted(press === 'one' ? shown : null)
      return
    }
    const pressed: Press = { edited: outcome === 'edited' ? edited : undefined, extra }
    const reply = sentOf(pressed, picked, preview)
    if (press === 'one' || !reply) {
      send(pressed)
      return
    }
    touch()
    setAsk({
      ...pressed,
      shown,
      sent: JSON.stringify(reply),
      label: labelOf(pressed),
      at: Date.now()
    })
  }

  return (
    <HqPlusApprovePhoneCard
      dark={dark}
      box={box}
      under={
        <>
          {goAhead?.said ? <p className="text-xs text-muted-foreground">{goAhead.said}</p> : null}
          {goAhead && !goAhead.tell ? null : (
            <HqPlusApprovePhoneTell
              value={note}
              label={words.tell}
              placeholder={goAhead?.tell?.hint ?? words.tellHint}
              to={goAhead?.tell?.to ?? words.tellTo}
              max={NOTE_MAX}
              disabled={off}
              onChange={(value) => {
                setDraft((now) => ({ ...now, note: value }))
                hold.keep({ note: value })
              }}
              onSend={tell}
            />
          )}
        </>
      }
    >
      <HqPlusApproveDecision
        key={key}
        place={outgoingPlaceInPickedThread(place, picked.threadTs !== null)}
        title={goAhead?.title ?? (held.title === head ? words.title : held.title)}
        only={goAhead?.only}
        head={head}
        text={text}
        unread={held.unread}
        at={held.at}
        canEdit={preview?.editable ?? held.canEdit}
        wrongChannel={
          wrongSpace
            ? { space: wrongSpace.name, channel: head.split(' · ')[0] ?? channel ?? '' }
            : null
        }
        options={options}
        picked={picked}
        busy={off || !!asking}
        error={unseen ? words.changed : (error ?? (changed ? words.changed : hint))}
        growsUp={false}
        aim={aim}
        words={words.card}
        {...hqPlusApprovePhoneControls}
        toChat={
          <>
            {goAhead?.drop ? (
              <HqPlusApprovePhoneButton
                type="button"
                size="xs"
                variant="ghost"
                disabled={off || !!asking}
                onClick={() => decide('rejected')}
              >
                {goAhead.drop}
              </HqPlusApprovePhoneButton>
            ) : null}
            {onOpenChat ? (
              <HqPlusApprovePhoneButton
                type="button"
                size="xs"
                variant="ghost"
                disabled={false}
                onClick={onOpenChat}
              >
                {words.toChat}
              </HqPlusApprovePhoneButton>
            ) : null}
          </>
        }
        confirm={
          asking ? (
            <HqPlusApprovePhoneConfirm
              yes={words.confirm(asking.label)}
              back={words.back}
              disabled={busy}
              onYes={() => {
                if (Date.now() - asking.at >= CONFIRM_AFTER_MS) {
                  send(asking)
                }
              }}
              onBack={touch}
            />
          ) : null
        }
        onEdit={(value) =>
          keep({
            body: text,
            edit: value === null ? null : value.slice(0, MAX_OUTGOING_BODY_LENGTH)
          })
        }
        onThread={(threadTs) => keep({ threadTs })}
        onWork={(workId) => keep({ workId })}
        onAlways={(always) => keep({ always })}
        onOpenLink={onOpenLink}
        onDecide={decide}
      />
    </HqPlusApprovePhoneCard>
  )
}
