import { useLayoutEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { workStatus, type HeadquartersCard } from '../../../src/shared/hq-headquarters'
import {
  mobileStructuredSessionHref,
  openMobileStructuredSession
} from '../session/native-chat/agent-session/open-mobile-structured-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { HqpButtons, HqpButton } from './mobile-hq-plus-parts'
import { chatRowText, MobileLeadNewerAnswer } from './MobileLeadLines'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOverviewPalette } from './hq-overview-phone-theme'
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
  return status === 'Open chat' ||
    status === 'In progress' ||
    (status === 'Reported' && card.chatOpen)
    ? 'Active'
    : 'Closed'
}

export function ReopenBoardChat({
  sessionId,
  worktreeId,
  client,
  hostId,
  executionHost,
  onNavigate
}: {
  sessionId: string | null
  worktreeId: string | null
  client: RpcClient | null
  hostId?: string | null
  executionHost?: ExecutionHostId
  onNavigate?: (href: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const turn = useRef(0)
  const opening = useRef(false)
  useLayoutEffect(() => {
    opening.current = false
    setBusy(false)
    setError('')
    return () => {
      turn.current++
    }
  }, [client, hostId, sessionId, worktreeId, executionHost])
  if (!sessionId || !worktreeId || !hostId || !client || !onNavigate) {
    return <Text style={hqpStyles.hint}>No confirmed chat in this workspace.</Text>
  }
  const open = async () => {
    if (opening.current) {
      return
    }
    opening.current = true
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
        onNavigate(
          workspaceRouteHref(mobileStructuredSessionHref(hostId, result.target), executionHost)
        )
      } else {
        setError('The original chat is unavailable on this host.')
      }
    } catch {
      if (current()) {
        setError('Could not reopen this chat. Check your connection.')
      }
    } finally {
      if (current()) {
        opening.current = false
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
type BoardChatProps = {
  board: boolean
  hostId?: string | null
  client: RpcClient | null
  onNavigate?: (href: string) => void
  onOpen: (chat: HqChatWireItem) => void
}

type ChatRef = {
  sessionId: string
  worktreeId: string | null
  executionHostId?: string | null
  label: string
}

function ChatActions({
  target,
  live,
  lead,
  hostId,
  client,
  onNavigate,
  onOpen,
  board
}: BoardChatProps & {
  target: ChatRef
  live: HqChatWireItem[]
  lead: boolean
}) {
  const gates = useOptionalHostProtocolGates()
  const chat = live[0]
  const workspace = target.worktreeId ?? chat?.worktreeId
  const host = target.executionHostId ?? chat?.executionHostId
  const parsed = parseExecutionHostId(host)
  const server = parsed?.kind === 'runtime' ? parsed.id : undefined
  const name = chat?.title || target.label
  if (
    live.length > 1 ||
    (host && !parsed) ||
    (chat && workspace && chat.worktreeId !== workspace) ||
    (chat && (server || chat.executionHostId) && host !== chat.executionHostId) ||
    (board && target.worktreeId && target.executionHostId === null)
  ) {
    return <Text style={hqpStyles.hint}>Refresh Board to confirm the workspace for {name}.</Text>
  }
  const scoped = client && rpcClientForExecutionHost(client, gates?.hostCapabilities ?? [], server)
  const canBrowse = board && hostId && workspace && parsed && onNavigate
  function browse(panel: 'files' | 'source-control') {
    if (!hostId || !workspace || !onNavigate) {
      return
    }
    const href = `/h/${encodeURIComponent(hostId)}/${panel}/${encodeURIComponent(workspace)}`
    onNavigate(workspaceRouteHref(href, server))
  }
  return (
    <View style={styles.actions}>
      {chat?.paneKey ? (
        <HqpButtons>
          <HqpButton
            label={`${lead ? 'Open chat' : 'Open agent'} · ${name}`}
            onPress={() => onOpen(chat)}
          />
        </HqpButtons>
      ) : (
        <>
          <Text style={hqpStyles.hint}>
            {lead ? 'Lead' : 'Agent'} · {name}
          </Text>
          <ReopenBoardChat
            client={scoped}
            hostId={hostId}
            sessionId={target.sessionId}
            worktreeId={workspace ?? null}
            executionHost={server}
            onNavigate={onNavigate}
          />
        </>
      )}
      {board && chat?.preview ? (
        <>
          <Text selectable style={hqpStyles.hint}>
            {chatRowText(chat)}
          </Text>
          <MobileLeadNewerAnswer chat={chat} style={hqpStyles.hint} />
        </>
      ) : null}
      {canBrowse ? (
        <HqpButtons>
          <HqpButton ghost label="Code · Files" onPress={() => browse('files')} />
          {!workspace?.startsWith('folder:') && workspace?.includes('::') ? (
            <HqpButton ghost label="Review changes" onPress={() => browse('source-control')} />
          ) : null}
        </HqpButtons>
      ) : null}
    </View>
  )
}

export function BoardChats({
  card,
  chats,
  ...props
}: BoardChatProps & { card: HeadquartersCard; chats: HqChatWireItem[] }) {
  const t = useMobileTranslation()
  const palette = useOverviewPalette()
  const [showClosed, setShowClosed] = useState(false)
  const rows = new Map<string, HqChatWireItem[]>()
  for (const chat of chats) {
    const id = hqPlusPhoneChatSession(chat)
    if (id) {
      rows.set(id, [...(rows.get(id) ?? []), chat])
    }
  }
  const action = (target: ChatRef) => (
    <ChatActions
      key={JSON.stringify([target.sessionId, target.worktreeId, target.executionHostId])}
      {...props}
      target={target}
      live={rows.get(target.sessionId) ?? []}
      lead={target.sessionId === card.lead}
    />
  )
  const other = [...new Set(card.members)].filter((id) => id !== card.lead)
  const closed: ChatRef[] = []
  const opened = other.flatMap((id) => {
    const saved = card.related?.find((r) => r.sessionId === id)
    const live = rows.get(id)?.[0]
    if (live) {
      return [saved ?? { sessionId: id, label: live.projectName, worktreeId: live.worktreeId }]
    }
    if (saved && props.board) {
      closed.push(saved)
    }
    return []
  })
  return (
    <>
      {card.lead ? (
        action({
          sessionId: card.lead,
          worktreeId: card.worktreeId,
          executionHostId: card.executionHostId,
          label: card.address ?? card.project ?? 'Lead'
        })
      ) : (
        <Text
          style={[hqpStyles.hint, !props.board && !card.members.length && { color: palette.mute }]}
        >
          {t('headquarters.missingLead', 'No confirmed lead for this work.')}
        </Text>
      )}
      {opened.map(action)}
      {closed.length ? (
        <HqpButtons>
          <HqpButton
            ghost
            label={`${showClosed ? 'Hide' : 'Show'} earlier chats · ${closed.length}`}
            onPress={() => setShowClosed((value) => !value)}
          />
        </HqpButtons>
      ) : null}
      {showClosed ? closed.map(action) : null}
    </>
  )
}

const styles = StyleSheet.create({ actions: { gap: 8 } })
