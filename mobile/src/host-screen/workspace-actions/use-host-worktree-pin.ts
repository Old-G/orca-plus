import { useCallback } from 'react'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import { savePinnedIds } from '../../storage/preferences'
import { SEND_OFFLINE, canSendNow } from '../../transport/rpc/phone-send-policy'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isSameWorktreeRow } from '../../worktree/row-presentation/worktree-host-row-identity'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreePinWrite } from '../host-screen-operations'
import type { HostScreenState } from '../use-host-screen-state'

/** Pins or unpins a workspace row, drawn before the host answers. */
export function useHostWorktreePin(args: {
  client: RpcClient | null
  clientForRow: (item: Pick<Worktree, 'hostId'>) => RpcClient | null
  hostId: string | undefined
  onRowTaken?: (row: Worktree, taken: boolean | 'deleted') => void
  state: Pick<
    HostScreenState,
    | 'pinnedIds'
    | 'setActionError'
    | 'setLastKnownWorktrees'
    | 'setPinnedIds'
    | 'setServerWorkspaces'
    | 'setWorktrees'
    | 'worktrees'
  >
}): { isRowPinned: (row: Worktree) => boolean; togglePin: (item: Worktree) => void } {
  const { client, clientForRow, hostId, onRowTaken } = args
  const {
    pinnedIds,
    setActionError,
    setLastKnownWorktrees,
    setPinnedIds,
    setServerWorkspaces,
    setWorktrees,
    worktrees
  } = args.state

  const updateLocalPins = useCallback(
    (worktreeId: string, pinned: boolean) => {
      // Switch point: a feed-built list keeps no pin cache of its own.
      if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
        return
      }
      setPinnedIds((prev) => {
        const next = new Set(prev)
        if (pinned) {
          next.add(worktreeId)
        } else {
          next.delete(worktreeId)
        }
        if (hostId) {
          void savePinnedIds(hostId, next)
        }
        return next
      })
    },
    [hostId, setPinnedIds]
  )

  // A list drawn elsewhere is never told of a tap, so only the row it read says what the desktop has.
  const isRowPinned = useCallback(
    (row: Worktree) => (onRowTaken ? row.isPinned : isWorktreePinned(row, pinnedIds)),
    [onRowTaken, pinnedIds]
  )

  const togglePin = useCallback(
    (item: Worktree) => {
      const writePin = (rowClient: RpcClient, isPinned: boolean) =>
        void worktreePinWrite
          .request(rowClient, { worktree: `id:${item.worktreeId}`, isPinned })
          .catch(() => {})
      // Drawn at once, so a refusal after that would leave a pin the computer never took.
      if (client && !canSendNow(client)) {
        setActionError(SEND_OFFLINE)
        return
      }
      // Why: the desktop pins a server's workspace on that server (worktree.set at its owner).
      if (item.hostId?.startsWith('runtime:')) {
        const rowClient = clientForRow(item)
        if (!rowClient) {
          return
        }
        const isPinned = !isRowPinned(item)
        setServerWorkspaces((prev) => ({
          ...prev,
          worktrees: prev.worktrees.map((w) =>
            isSameWorktreeRow(w, item) ? { ...w, isPinned } : w
          )
        }))
        writePin(rowClient, isPinned)
        return
      }
      const { worktreeId } = item
      // A list drawn elsewhere leaves this one unread, so the pressed row decides.
      const worktree = onRowTaken ? item : worktrees.find((w) => w.worktreeId === worktreeId)
      const newPinned = !(worktree ? isRowPinned(worktree) : pinnedIds.has(worktreeId))

      setWorktrees((prev) =>
        prev.map((w) => (w.worktreeId === worktreeId ? { ...w, isPinned: newPinned } : w))
      )
      setLastKnownWorktrees((prev) =>
        prev.map((w) => (w.worktreeId === worktreeId ? { ...w, isPinned: newPinned } : w))
      )

      updateLocalPins(worktreeId, newPinned)

      if (client) {
        writePin(client, newPinned)
      }
    },
    [
      client,
      clientForRow,
      isRowPinned,
      onRowTaken,
      worktrees,
      pinnedIds,
      updateLocalPins,
      setActionError,
      setServerWorkspaces,
      setWorktrees,
      setLastKnownWorktrees
    ]
  )
  return { isRowPinned, togglePin }
}
