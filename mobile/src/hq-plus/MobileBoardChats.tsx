import { useLayoutEffect, useRef, useState } from 'react'
import { Text } from 'react-native'
import { workStatus, type HeadquartersCard } from '../../../src/shared/hq-headquarters'
import {
  mobileStructuredSessionHref,
  openMobileStructuredSession
} from '../session/native-chat/agent-session/open-mobile-structured-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { HqpButtons, HqpButton } from './mobile-hq-plus-parts'
import { hqpStyles } from './hq-plus-phone-theme'

export const lanes = ['All', 'Needs you', 'Routing', 'Active', 'Waiting', 'Closed'] as const
export type Lane = (typeof lanes)[number]
export function boardLane(card: HeadquartersCard): Lane {
  const status = workStatus(card)
  if (status === 'Needs you') {
    return 'Needs you'
  }
  if (card.review) {
    return 'Routing'
  }
  if (status === 'Waiting') {
    return 'Waiting'
  }
  return status === 'Open chat' || status === 'In progress' ? 'Active' : 'Closed'
}

export function ReopenBoardChat({
  sessionId,
  worktreeId,
  client,
  hostId,
  onNavigate
}: {
  sessionId: string | null
  worktreeId: string | null
  client: RpcClient | null
  hostId?: string | null
  onNavigate?: (href: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const turn = useRef(0)
  useLayoutEffect(
    () => () => {
      turn.current++
    },
    [client, hostId, sessionId, worktreeId]
  )
  if (!sessionId || !worktreeId || !hostId || !client || !onNavigate) {
    return <Text style={hqpStyles.hint}>No confirmed chat in this workspace.</Text>
  }
  const open = async () => {
    const ticket = ++turn.current
    const current = () => turn.current === ticket
    setBusy(true)
    setError('')
    try {
      const result = await openMobileStructuredSession({
        client,
        current,
        source: { kind: 'history', structuredSession: { sessionId, workspaceId: worktreeId } }
      })
      if (!current()) {
        return
      }
      if (
        result.kind === 'opened' &&
        result.target.sessionId === sessionId &&
        result.target.worktreeId === worktreeId
      ) {
        onNavigate(mobileStructuredSessionHref(hostId, result.target))
      } else {
        setError('The original chat is unavailable on this host.')
      }
    } catch {
      if (current()) {
        setError('Could not reopen this chat. Check your connection.')
      }
    } finally {
      if (current()) {
        setBusy(false)
      }
    }
  }
  return (
    <>
      <HqpButtons>
        <HqpButton
          label={busy ? 'Reopening…' : 'Reopen this chat'}
          disabled={busy}
          onPress={() => void open()}
        />
      </HqpButtons>
      {error ? <Text style={hqpStyles.error}>{error}</Text> : null}
    </>
  )
}
