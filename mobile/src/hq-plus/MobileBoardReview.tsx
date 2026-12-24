import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { hqpCardDraft } from './hq-plus-phone-column'
import { HQP_OFFLINE, type HqpCardHold, type HqpDraftWords } from './hqp-card-settling'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Text, TextInput, View, StyleSheet } from 'react-native'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type {
  BoardPreview,
  BoardRequest,
  BoardResult
} from '../../../src/shared/rpc-contract/hq-board-params'
import { reviewActions, type ReviewCommand } from '../../../src/shared/hq-work-review'
import { MAX_OUTGOING_BODY_LENGTH } from '../../../src/shared/outgoing-approval/outgoing-action'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import { boardReview } from './hq-plus-phone-operations'
import { hqp, hqpStyles } from './hq-plus-phone-theme'
import { HqpButton, HqpButtons } from './mobile-hq-plus-parts'

type Props = { client: RpcClient | null; onChanged: () => void }
const denied =
  'On the Mac, open Settings → Mobile → Paired devices and allow Board approvals for this phone.'
const changed = 'This review expired or changed. Refresh and check the latest version.'
const offline = 'Decision unconfirmed. Refresh before trying again.'
const labels: Record<ReviewCommand['action'], string> = {
  accept: 'Approve scope',
  decline: 'Reject',
  report: 'Submit result',
  verify: 'Approve result',
  revise: 'Request changes'
}

function useDecision({ client, onChanged }: Props, hold?: HqpCardHold) {
  const active = useRef(false)
  const generation = useRef(0)
  useLayoutEffect(
    () => () => {
      generation.current++
      active.current = false
    },
    [client]
  )
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [saved, setSaved] = useState(false)
  useLayoutEffect(() => {
    setBusy(false)
    setMessage('')
    setSaved(false)
  }, [client])
  async function run(request: BoardRequest, preview?: (value: BoardPreview) => void) {
    if (!client || active.current || saved) {
      return
    }
    // Why: the held card is gone from the screen by the time the Mac answers.
    const held = request.kind === 'decide' ? hold : undefined
    if (held && !held.begin()) {
      return
    }
    const ticket = generation.current
    const current = () => generation.current === ticket
    active.current = true
    setBusy(true)
    setMessage('')
    try {
      const result = await runRpcOperation(
        client,
        boardReview,
        request,
        // Why: a look may wait for the link; a decision must not be made by its return.
        request.kind === 'preview' ? undefined : { failWhenDisconnected: true }
      )
      if (held) {
        held.end(result.kind === 'saved' ? null : result.kind === 'denied' ? denied : changed)
        onChanged()
      }
      if (!current()) {
        return
      }
      if (result.kind === 'saved') {
        setSaved(true)
        setMessage('Decision recorded.')
        if (!held) {
          onChanged()
        }
      } else if (
        result.kind === 'preview' &&
        request.kind === 'preview' &&
        result.preview.draftId === request.draftId
      ) {
        preview?.(result.preview)
      } else {
        setMessage(result.kind === 'denied' ? denied : changed)
      }
    } catch (error) {
      const lost = isHostNotConnectedError(error) ? HQP_OFFLINE : offline
      held?.end(lost)
      if (!current()) {
        return
      }
      setMessage(
        request.kind === 'preview'
          ? 'Review unavailable. Check your Mac version and connection.'
          : lost
      )
    } finally {
      if (current()) {
        active.current = false
        setBusy(false)
      }
    }
  }
  const said = message || (busy ? '' : hold?.reason)
  return {
    run,
    disabled: busy || !client || saved,
    saved,
    status: said ? <Text style={saved ? hqpStyles.hint : hqpStyles.error}>{said}</Text> : null
  }
}

export function MobileWorkReview({ card, ...props }: Props & { card: HeadquartersCard }) {
  const [note, setNote] = useState('')
  useLayoutEffect(() => setNote(''), [props.client, card.workId, card.result?.token])
  const { run, disabled, status } = useDecision(props)
  const { result, room, workId } = card
  if (!result || !room || !reviewActions(result).length) {
    return null
  }
  return (
    <View style={s.panel}>
      <Text style={hqpStyles.label}>Work decision · version {result.version}</Text>
      <Text style={hqpStyles.hint}>
        Record a decision for this work. Outgoing actions are approved separately.
      </Text>
      <TextInput
        multiline
        maxLength={1000}
        value={note}
        onChangeText={setNote}
        editable={!disabled}
        style={s.field}
        placeholder="Scope, evidence or requested changes"
        placeholderTextColor={hqp.faint}
      />
      <HqpButtons>
        {reviewActions(result).map((action) => (
          <HqpButton
            key={action}
            label={labels[action]}
            disabled={disabled || (action !== 'verify' && !note.trim())}
            onPress={() =>
              void run({
                kind: 'work',
                command: { workId, room, action, note, token: result.token }
              })
            }
          />
        ))}
      </HqpButtons>
      {status}
    </View>
  )
}

type Choice = Extract<BoardRequest, { kind: 'decide' }>['reply']['action']
const confirm: Record<Choice, string> = {
  approve: 'Confirm approval',
  reject: 'Confirm rejection',
  edit: 'Approve edited text',
  revise: 'Return to agent'
}

export function MobileOutgoingReview({
  draftId,
  hold,
  words = hold,
  ...props
}: Props & { draftId: string; hold?: HqpCardHold; words?: HqpDraftWords }) {
  const [preview, setPreview] = useState<BoardPreview | null>(null)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [edit, setEdit] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const text = choice === 'edit' ? (edit ?? preview?.body ?? '') : note
  const { run, disabled, saved, status } = useDecision(props, hold)
  const close = useCallback(() => {
    setPreview(null)
    setChoice(null)
    setEdit(null)
    setNote('')
  }, [])
  useLayoutEffect(close, [close, draftId, props.client])
  useEffect(() => {
    if (saved) {
      words?.forget()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved])
  function show(next: BoardPreview) {
    setPreview(next)
    // Why: an edit of a text the agent has changed since would send the old words.
    const kept = words?.draft()
    setEdit(kept?.body === next.body ? (kept.edit ?? null) : null)
    setNote(kept?.note ?? '')
    hold?.read()
  }
  function type(value: string) {
    if (choice === 'edit') {
      setEdit(value)
      words?.keep({ body: preview?.body, edit: value })
    } else {
      setNote(value)
      words?.keep({ note: value })
    }
  }
  function decide() {
    if (!preview || !choice) {
      return
    }
    const { token, expires } = preview
    const reply: Extract<BoardRequest, { kind: 'decide' }>['reply'] =
      choice === 'edit'
        ? { action: choice, text }
        : choice === 'revise'
          ? { action: choice, note: text }
          : { action: choice }
    void run({ kind: 'decide', draftId, token, expires, reply })
  }
  const writing = choice === 'edit' || choice === 'revise'
  return (
    <View style={s.panel}>
      {!saved && !preview ? (
        <HqpButtons>
          <HqpButton
            disabled={disabled}
            label="Review outgoing action"
            onPress={() => void run({ kind: 'preview', draftId }, show)}
          />
        </HqpButtons>
      ) : null}
      {preview && !saved ? (
        <View style={s.panel}>
          <Text style={hqpStyles.label}>Outgoing · {preview.room ?? 'Unassigned'}</Text>
          <Text selectable style={s.body}>
            {preview.title}
          </Text>
          <Text selectable style={s.body}>
            Target · {preview.target}
            {preview.thread ? ' · Thread ' + preview.thread : ''}
          </Text>
          {preview.work ? <Text style={hqpStyles.hint}>Work · {preview.work}</Text> : null}
          {choice !== 'edit' ? (
            <Text selectable style={s.body}>
              {preview.body}
            </Text>
          ) : null}
          {writing ? (
            <TextInput
              style={s.field}
              multiline
              editable={!disabled}
              placeholder="What should the agent change?"
              placeholderTextColor={hqp.faint}
              value={text}
              onChangeText={type}
              maxLength={choice === 'edit' ? MAX_OUTGOING_BODY_LENGTH : 1000}
            />
          ) : null}
          {choice ? (
            <>
              <Text style={hqpStyles.hint}>
                {choice === 'reject' || choice === 'revise'
                  ? 'This action will not run.'
                  : 'This releases one external action without an added footer.'}
              </Text>
              <HqpButtons>
                <HqpButton
                  main
                  label={confirm[choice]}
                  disabled={disabled || (writing && !text.trim())}
                  onPress={decide}
                />
                <HqpButton ghost label="Back" disabled={disabled} onPress={() => setChoice(null)} />
              </HqpButtons>
            </>
          ) : (
            <HqpButtons>
              <HqpButton label="Approve" disabled={disabled} onPress={() => setChoice('approve')} />
              {preview.editable ? (
                <HqpButton label="Edit" disabled={disabled} onPress={() => setChoice('edit')} />
              ) : null}
              <HqpButton label="Reject" disabled={disabled} onPress={() => setChoice('reject')} />
              <HqpButton
                label="Request changes"
                disabled={disabled}
                onPress={() => setChoice('revise')}
              />
            </HqpButtons>
          )}
          <HqpButtons>
            <HqpButton
              ghost
              label="Close review"
              disabled={disabled}
              onPress={() => {
                words?.forget()
                close()
              }}
            />
          </HqpButtons>
        </View>
      ) : null}
      {status}
    </View>
  )
}

/** Held messages of the room, as the Mac lists them for this phone. */
export function useBoardOutbox({ client, room, onChanged }: Props & { room: string | null }) {
  const read = useCallback(
    async (rpc: RpcClient) => ({
      value: await runRpcOperation(rpc, boardReview, { kind: 'list', room })
    }),
    [room]
  )
  const { state, refresh } = useMobileHqPoll<BoardResult>(client, read)
  const result = state.status === 'ready' ? state.value : null
  const said =
    state.status === 'error'
      ? 'Outgoing review unavailable. Check the Mac version and connection.'
      : result?.kind === 'denied'
        ? denied
        : null
  return {
    items: result?.kind === 'list' ? result.items : [],
    said: said ? <Text style={hqpStyles.hint}>{said}</Text> : null,
    changed: useCallback(() => {
      refresh()
      onChanged()
    }, [refresh, onChanged])
  }
}

export function BoardOutboxItem({
  item,
  ...props
}: Props & {
  words: HqpDraftWords
  item: Extract<BoardResult, { kind: 'list' }>['items'][number]
}) {
  return (
    <View style={s.card}>
      <Text style={s.body}>{item.title}</Text>
      <MobileOutgoingReview draftId={item.draftId} {...props} />
    </View>
  )
}

const s = StyleSheet.create({
  panel: { gap: 8 },
  card: {
    borderWidth: 1,
    borderColor: hqp.line,
    backgroundColor: hqp.card,
    padding: 12,
    borderRadius: 12,
    gap: 8
  },
  body: { color: hqp.fg, fontSize: 14, lineHeight: 20 },
  field: {
    color: hqp.fg,
    backgroundColor: hqp.soft2,
    borderRadius: 12,
    padding: 12,
    minHeight: 88,
    textAlignVertical: 'top'
  }
})

export function ReviewCard({ card, ctx }: { card: HqPlusCard; ctx: HqpFeedContext }) {
  const draftId = hqpCardDraft(card, ctx.outbox?.listed)
  return draftId ? (
    <MobileOutgoingReview
      key={draftId}
      draftId={draftId}
      client={ctx.client}
      onChanged={ctx.onChanged}
      hold={ctx.settling?.of(card, ctx.client)}
      words={ctx.outbox?.wordsOf(draftId)}
    />
  ) : (
    <Text style={hqpStyles.hint}>Open this draft on the Mac.</Text>
  )
}
