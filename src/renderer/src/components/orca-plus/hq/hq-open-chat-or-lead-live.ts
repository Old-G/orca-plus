// Custom build (hq-to-chat-revive, T9): the real hands of `openHqChatOrLead` — the store, the runtime and
// the chat's input line. The decisions stay in hq-open-chat-or-lead.ts, where they are tested.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appendToNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isHqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { hqResultField, isHqSessionsResult } from '../../../../../shared/hq-plus-rpc-readers'
import { useAppStore } from '@/store'
import { tryOpenHqHistoryEntry } from './hq-history-open'
import { hqNewChatAsk } from './hq-chat-ask'
import {
  hqParentChain,
  openHqChatOrLead,
  openHqChatOrSuccessor,
  type HqChatTarget,
  type HqOpenDeps,
  type HqOpenOutcome
} from './hq-open-chat-or-lead'

/** The plan whose `Lead chat:` line names the Shtab. */
export const HQ_SHTAB_PLAN = 'shtab'

async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
  const reply = await window.api.runtime.call({ method, params })
  if (!reply.ok) {
    throw new Error(`${method} failed`)
  }
  return reply.result
}

function worktreeOfOpenTab(sessionId: string): string | null {
  const tabs = useAppStore.getState().unifiedTabsByWorktree
  const matching = Object.keys(tabs).filter((id) =>
    tabs[id]?.some((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)
  )
  return matching.length === 1 ? matching[0] : null
}

async function withWorktree(chat: HqChatTarget): Promise<HqChatTarget> {
  if (chat.worktreeId) {
    return chat
  }
  const open = worktreeOfOpenTab(chat.sessionId)
  if (open) {
    return { ...chat, worktreeId: open }
  }
  const sessions = await call('hq.sessions', {})
  const known = isHqSessionsResult(sessions)
    ? sessions.sessions.find((session) => session.sessionId === chat.sessionId)
    : undefined
  if (known?.worktreeId) {
    return { ...chat, worktreeId: known.worktreeId }
  }
  // Why: the list holds only the latest chats; an older one still has its own record.
  const recorded = hqResultField(
    await call('hq.liveChat', { sessionId: chat.sessionId }).catch(() => null),
    'worktreeId'
  )
  return { ...chat, worktreeId: typeof recorded === 'string' && recorded ? recorded : null }
}

async function goesOnIn(chat: HqChatTarget): Promise<HqChatTarget | null> {
  const tabs = Object.values(useAppStore.getState().unifiedTabsByWorktree).flat()
  if (tabs.some((tab) => tab.contentType === 'agent-session' && tab.entityId === chat.sessionId)) {
    return null
  }
  const reply = await call('hq.sessions', {})
  const row = isHqSessionsResult(reply)
    ? reply.sessions.find((session) => session.sessionId === chat.sessionId)
    : undefined
  const next = row?.wentOnIn ?? row?.handedOffTo
  // No worktree: its open tab names the place better than the journal does (withWorktree).
  return next ? { sessionId: next, worktreeId: null } : null
}

function leadSessionOf(reply: unknown): string | null {
  const id = hqResultField(reply, 'sessionId')
  return typeof id === 'string' && id ? id : null
}

/** Why `current` (Codex 02.12): the check runs where the chat is actually shown, after every await. */
async function openLive(chat: HqChatTarget, current: () => boolean): Promise<boolean> {
  const where = await withWorktree(chat)
  if (!where.worktreeId) {
    return false
  }
  const outcome = await tryOpenHqHistoryEntry(
    {
      worktreeId: where.worktreeId,
      sessionId: where.sessionId,
      tabId: structuredAgentSessionTabId(where.sessionId)
    },
    { current }
  )
  return outcome === 'opened'
}

export async function openExactBoardChat(
  chat: HqChatTarget,
  /** The caller tells the owner itself. */
  { quiet = false }: { quiet?: boolean } = {}
): Promise<HqOpenOutcome> {
  const current = hqNewChatAsk()
  const opened = await openHqChatOrSuccessor(chat, {
    open: (target) => openLive(target, current),
    goesOnIn,
    current
  })
  if (!current()) {
    return { kind: 'cancelled' }
  }
  if (!opened) {
    if (!quiet) {
      toast.error('This chat could not be reopened. Its work and saved draft are unchanged.')
    }
    return { kind: 'none' }
  }
  return { kind: 'chat' }
}

/** The recorded chat itself, never the one its work went on in: Progress says that in words. */
export async function openRecordedChat(sessionId: string): Promise<'chat' | 'none' | 'cancelled'> {
  const current = hqNewChatAsk()
  const opened = await openLive({ sessionId, worktreeId: null }, current).catch(() => false)
  if (!current()) {
    return 'cancelled'
  }
  return opened ? 'chat' : 'none'
}

type ChatToOpen = HqChatTarget & { guessed: boolean }

async function chatsToOpen(sessionId: string): Promise<ChatToOpen[]> {
  const reply = await call('hq.liveChat', { sessionId }).catch(() => null)
  const rows = hqResultField(reply, 'open')
  return (Array.isArray(rows) ? rows : []).flatMap((row: unknown) => {
    const id = hqResultField(row, 'sessionId')
    const worktreeId = hqResultField(row, 'worktreeId')
    return typeof id === 'string' && id
      ? [
          {
            sessionId: id,
            worktreeId:
              worktreeOfOpenTab(id) ?? (typeof worktreeId === 'string' ? worktreeId : null),
            guessed: hqResultField(row, 'guessed') === true
          }
        ]
      : []
  })
}

/**
 * T8: «Open chat» on a Router card — the open chat the work goes on in, else its likely Lead (`lead`), else
 * the closed chat from History. Never throws and shows no notice: the card says what came of it.
 */
export async function openHqRouterChat(sessionId: string): Promise<HqOpenOutcome['kind']> {
  const current = hqNewChatAsk()
  const known = await chatsToOpen(sessionId)
  for (const chat of known) {
    const shown = current() && (await openLive(chat, current).catch(() => false))
    if (!current()) {
      return 'cancelled'
    }
    if (shown) {
      return chat.guessed ? 'lead' : 'chat'
    }
  }
  if (known.length > 0) {
    return 'none'
  }
  return (await openExactBoardChat({ worktreeId: null, sessionId }, { quiet: true })).kind
}

const liveDeps: Omit<HqOpenDeps, 'open'> = {
  goesOnIn,
  leadsOf: async (sessionId) => {
    const found: HqChatTarget[] = []
    const links = await call('hq.chatLinks', {}).catch(() => null)
    if (isHqChatLinksResult(links)) {
      found.push(
        ...hqParentChain(links, sessionId).map((id) => ({ worktreeId: null, sessionId: id }))
      )
    }
    const planLead = leadSessionOf(
      await call('hq.lead', { callerSessionId: sessionId }).catch(() => null)
    )
    if (planLead) {
      found.push({ worktreeId: null, sessionId: planLead })
    }
    return found
  },
  shtab: async () => {
    const lead = leadSessionOf(await call('hq.lead', { plan: HQ_SHTAB_PLAN }))
    return lead ? { worktreeId: null, sessionId: lead } : null
  },
  putDraft: (chat, text) => {
    appendToNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(chat.sessionId), { text })
  }
}

/** «To chat» and its kin: the chat itself, or its Lead / the Shtab with `draft` waiting in the input. */
export async function openHqChatOrLeadLive(
  chat: HqChatTarget,
  draft: string | null
): Promise<HqOpenOutcome> {
  if (draft === null) {
    return openExactBoardChat(chat)
  }
  // Why: only the newest ask may still show a fallback chat; a chat the owner picks ends it too.
  const current = hqNewChatAsk()
  const outcome = await openHqChatOrLead(chat, draft, {
    ...liveDeps,
    open: (target) => openLive(target, current),
    current
  })
  if (outcome.kind === 'lead' || outcome.kind === 'shtab') {
    toast(
      outcome.kind === 'lead'
        ? translate('auto.hqToChat.lead', 'The chat is closed — its Lead is open instead')
        : translate('auto.hqToChat.shtab', 'The chat is closed — the Shtab is open instead'),
      {
        description: draft
          ? translate('auto.hqToChat.draft', 'The card is in the input line, not sent')
          : undefined
      }
    )
  } else if (outcome.kind === 'none') {
    toast.error(
      translate(
        'auto.hqToChat.none',
        'The chat is closed and no Lead or Shtab chat could be opened'
      )
    )
  }
  return outcome
}
