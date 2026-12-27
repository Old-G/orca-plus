// Custom build (hq-history): opening a History row in HQ — the chat itself while its tab is open, a
// closed native chat brought back from its record first. HQ stays in front either way.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredSessionOpenFeedback } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  refreshPairedStructuredSessionTab,
  revealStructuredSession,
  withStructuredSessionRestoreTimeout
} from '@/lib/agent-session/open/structured-session-restore'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { HqHistoryEntry } from '../../../../../shared/hq-chat-history'
import { hqChatKey } from './hq-chat-list'
import { openHqChat } from './hq-chat-open'
import { hqNewChatAsk } from './hq-chat-ask'

// Why: upstream dropped refreshStructuredSessionTabs (#55253); this is its open path's refresh.
// Custom build (agent-focus): exported so `orca agent focus` brings a chat back the same way.
export function refreshHqHistoryChatTabs(
  worktreeId: string,
  sessionId: string,
  host: RuntimeClientTarget
): Promise<unknown> {
  return host.kind === 'environment'
    ? refreshPairedStructuredSessionTab(host.environmentId, worktreeId, sessionId, {})
    : withStructuredSessionRestoreTimeout(refreshLocalStructuredSessionWorktreeTabs(worktreeId))
}

export function isHqHistoryTabOpen(
  entry: Pick<HqHistoryEntry, 'worktreeId' | 'tabId'>,
  tabsByWorktree: Record<string, Tab[]>
): boolean {
  const { worktreeId, tabId } = entry
  return Boolean(worktreeId && tabId && tabsByWorktree[worktreeId]?.some((t) => t.id === tabId))
}

/** A closed terminal agent has no record to reopen; only native chats come back. */
export function canOpenHqHistoryEntry(
  entry: HqHistoryEntry,
  tabsByWorktree: Record<string, Tab[]>
): boolean {
  return isHqHistoryTabOpen(entry, tabsByWorktree) || Boolean(entry.worktreeId && entry.sessionId)
}

type HqChatRef = Pick<HqHistoryEntry, 'worktreeId' | 'tabId' | 'sessionId'>

/** Codex 02.12: `current` — a Lead fallback's ask; it opens nothing once the owner picked another chat.
 *  T6 (owner 03.12): `show: false` — bring a closed chat back to the list without opening it in HQ. */
type HqOpenAsk = {
  current?: () => boolean
  show?: boolean
  /** T6 (Codex r3): the owner's own open, still his newest pick; a later pick or Ask HQ wins over a slow restore. */
  newest?: () => boolean
}

function openIfListed(entry: HqChatRef, ask: HqOpenAsk): boolean {
  if (!entry.worktreeId) {
    return false
  }
  const tabs = useAppStore.getState().unifiedTabsByWorktree[entry.worktreeId] ?? []
  const candidates = tabs.filter((tab) =>
    entry.sessionId
      ? tab.contentType === 'agent-session' && tab.entityId === entry.sessionId
      : tab.id === entry.tabId
  )
  if (candidates.length !== 1) {
    return false
  }
  if (ask.current?.() === false) {
    return false
  }
  if (ask.show === false) {
    return true
  }
  openHqChat(hqChatKey(entry.worktreeId, candidates[0].id), { byAsk: ask.current !== undefined })
  return true
}

export type HqHistoryOpenOutcome =
  | 'opened'
  | 'no-record'
  | 'gone'
  | 'host-cannot-open'
  | 'background-unsupported'
  | 'unavailable'

/** Shows the chat, bringing a closed one back from its record; says why when it cannot, and shows nothing. */
export async function tryOpenHqHistoryEntry(
  entry: HqChatRef,
  ask: HqOpenAsk = {}
): Promise<HqHistoryOpenOutcome> {
  if (openIfListed(entry, ask)) {
    return 'opened'
  }
  if (!entry.worktreeId || !entry.sessionId) {
    return 'no-record'
  }
  // Why (Codex 02.12): a stale ask must not reveal (publish or activate) the old chat's tab.
  if (ask.current?.() === false) {
    return 'unavailable'
  }
  const outcome = await revealStructuredSession({
    worktreeId: entry.worktreeId,
    sessionId: entry.sessionId,
    ...(ask.show === false ? { activate: false as const } : {})
  })
  if (
    outcome === 'gone' ||
    outcome === 'host-cannot-open' ||
    outcome === 'background-unsupported'
  ) {
    return outcome
  }
  // Why: upstream's reveal now resolves to the opened target itself instead of 'revealed'.
  if (typeof outcome === 'object' && 'sessionId' in outcome) {
    if (outcome.sessionId !== entry.sessionId || outcome.worktreeId !== entry.worktreeId) {
      return 'unavailable'
    }
    // Why: the republished tab reaches the store through the inventory, so it is read once more.
    // Why: upstream's refresh needs the chat's host; it is the one the reveal above dialed.
    const host = runtimeTargetForOwnerEnvironment(
      runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), entry.worktreeId)
    )
    await refreshHqHistoryChatTabs(entry.worktreeId, entry.sessionId, host).catch(() => undefined)
    // Why: superseded meanwhile — the chat is back in the list, the owner's newer pick stays in front.
    const superseded = ask.newest?.() === false
    if (openIfListed(entry, superseded ? { ...ask, show: false } : ask)) {
      return 'opened'
    }
  }
  return 'unavailable'
}

export async function openHqHistoryEntry(
  entry: HqChatRef,
  // Why (Codex r3): `quiet` — a list refresh after a confirmed send; nothing for the owner to do.
  { show = true, quiet = false }: { show?: boolean; quiet?: boolean } = {}
): Promise<HqHistoryOpenOutcome> {
  const outcome = await tryOpenHqHistoryEntry(
    entry,
    show ? { newest: hqNewChatAsk() } : { show: false }
  )
  if (outcome === 'gone') {
    structuredSessionOpenFeedback.gone()
  } else if (outcome === 'host-cannot-open') {
    structuredSessionOpenFeedback.hostCannotOpen()
  } else if (outcome === 'background-unsupported' && !quiet) {
    // Why (Codex r2/r3 04.12): only the background reopen is missing on that host; Open still works.
    toast.message(
      translate(
        'auto.hqHistoryOpen.noBackgroundOpen',
        'The paired host can’t open this chat in the background. Open it to see it here.'
      ),
      {
        action: {
          label: translate('auto.hqHistoryOpen.open', 'Open'),
          onClick: () => void openHqHistoryEntry(entry)
        }
      }
    )
  } else if (outcome === 'unavailable') {
    structuredSessionOpenFeedback.unavailable()
  }
  return outcome
}
