// Custom build (phone-report-accept): the proposals a report waits on, read from its file as the Mac's card
// does. None while the file is unread, so the card never offers a number it does not know.
import { useCallback } from 'react'
import { summarizeHqPlusReport } from '../../../src/shared/hq-plus-screen'
import { hqWikiPageRead } from '../hq/hq-messenger-operations'
import { useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'

const NONE: readonly number[] = []

/** `path` is null for a card that is no open report. */
export function useHqpReportProposals(
  client: RpcClient | null,
  path: string | null
): readonly number[] {
  const read = useCallback(
    async (rpc: RpcClient): Promise<{ value: readonly number[] } | { error: string }> => {
      if (!path) {
        return { value: NONE }
      }
      const reply = await runRpcOperation(rpc, hqWikiPageRead, { path })
      return reply.ok
        ? { value: summarizeHqPlusReport(reply.markdown, path).proposals }
        : { error: reply.error }
    },
    [path]
  )
  const { state } = useMobileHqPoll(path ? client : null, read)
  return state.status === 'ready' ? state.value : NONE
}
