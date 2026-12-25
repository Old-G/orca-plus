import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { HQP_OFFLINE } from './hqp-card-settling'
import { MobileOutgoingReview } from './MobileOutgoingReview'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Text, TextInput, View, StyleSheet } from 'react-native'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { BoardRequest, BoardResult } from '../../../src/shared/rpc-contract/hq-board-params'
import { reviewActions, type ReviewCommand } from '../../../src/shared/hq-work-review'
import {
  OUTGOING_APPROVAL_ACTION,
  splitOutgoingApprovalBody
} from '../../../src/shared/outgoing-approval/outgoing-approval-bell'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import { readBoard } from './board-read'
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

function useDecision({ client, onChanged }: Props) {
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
  async function run(request: Extract<BoardRequest, { kind: 'work' }>) {
    if (!client || active.current || saved) {
      return
    }
    const ticket = generation.current
    const current = () => generation.current === ticket
    active.current = true
    setBusy(true)
    setMessage('')
    try {
      // Why: a decision must not be made by the link's return.
      const result = await runRpcOperation(client, boardReview, request, {
        failWhenDisconnected: true
      })
      if (!current()) {
        return
      }
      if (result.kind === 'saved') {
        setSaved(true)
        setMessage('Decision recorded.')
        onChanged()
      } else {
        setMessage(result.kind === 'denied' ? denied : changed)
      }
    } catch (error) {
      if (current()) {
        setMessage(isHostNotConnectedError(error) ? HQP_OFFLINE : offline)
      }
    } finally {
      if (current()) {
        active.current = false
        setBusy(false)
      }
    }
  }
  return {
    run,
    disabled: busy || !client || saved,
    status: message ? <Text style={saved ? hqpStyles.hint : hqpStyles.error}>{message}</Text> : null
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

/** Held messages of the room, as the Mac lists them for this phone. */
export function useBoardOutbox({ client, room, onChanged }: Props & { room: string | null }) {
  const read = useCallback(
    async (rpc: RpcClient, signal: AbortSignal) => ({
      value: await readBoard(rpc, { kind: 'list', room }, signal)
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

/** A held message with no card of its own in the feed. */
export function BoardOutboxItem({
  item,
  ctx
}: {
  item: Extract<BoardResult, { kind: 'list' }>['items'][number]
  ctx: HqpFeedContext
}) {
  return (
    <View style={s.card}>
      <MobileOutgoingReview
        draftId={item.draftId}
        held={{
          place: null,
          title: item.title,
          head: item.title,
          text: '',
          unread: false,
          at: null,
          canEdit: false
        }}
        holdOf={(settling) => settling.ofHeld(item.draftId, ctx.client)}
        cardId={null}
        sessionId={null}
        ctx={ctx}
      />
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
  field: {
    color: hqp.fg,
    backgroundColor: hqp.soft2,
    borderRadius: 12,
    padding: 12,
    minHeight: 88,
    textAlignVertical: 'top'
  }
})

export function ReviewCard({
  card,
  draftId,
  ctx
}: {
  card: HqPlusCard
  draftId: string
  ctx: HqpFeedContext
}) {
  const { inbox } = card
  return (
    <MobileOutgoingReview
      key={draftId}
      draftId={draftId}
      held={{
        ...splitOutgoingApprovalBody(inbox?.body ?? card.body),
        title: inbox?.title ?? card.title.replace(/^Approve:\s*/, ''),
        unread: inbox?.readAt === null,
        at: inbox?.createdAt ?? card.at,
        canEdit: !!inbox?.actions.some((action) => action.id === OUTGOING_APPROVAL_ACTION.edit)
      }}
      holdOf={(settling) => settling.of(card, ctx.client)}
      cardId={card.id}
      sessionId={card.sessionId}
      ctx={ctx}
    />
  )
}
