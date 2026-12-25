// Custom build (hq-plus-views): a look at held messages outlives a lost link; a decision never does.
import type { BoardRequest, BoardResult } from '../../../src/shared/rpc-contract/hq-board-params'
import { delayUnlessAborted } from '../../../src/shared/concurrency/abort-aware-delay'
import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../../src/shared/concurrency/abort-signal-reason'
import {
  CUTOVER_RETRY_DELAY_MS,
  isHostNotConnectedError,
  shouldRetryHostQuery
} from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { boardReview } from './hq-plus-phone-operations'

/** The kinds that change nothing on the Mac; the type keeps a decision from ever waiting here. */
export type BoardRead = Extract<BoardRequest, { kind: 'list' | 'preview' | 'ask' }>

function linkUp(client: RpcClient, signal: AbortSignal): Promise<void> {
  if (client.getState() === 'connected') {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const left = (): void => {
      stop()
      reject(abortSignalReason(signal))
    }
    const stop = client.onStateChange((state) => {
      if (state === 'connected') {
        stop()
        signal.removeEventListener('abort', left)
        resolve()
      }
    })
    signal.addEventListener('abort', left, { once: true })
  })
}

/** Without a link it waits and asks once the link is back; an error over a live link is thrown. */
export async function readBoard(
  client: RpcClient,
  request: BoardRead,
  signal: AbortSignal
): Promise<BoardResult> {
  let retried = false
  for (;;) {
    throwIfSignalAborted(signal)
    await linkUp(client, signal)
    try {
      // Why explicit: an app older than this page refuses the method offline unless told to wait.
      return await runRpcOperation(client, boardReview, request, {
        signal,
        failWhenDisconnected: false
      })
    } catch (error) {
      throwIfSignalAborted(signal)
      if (client.getState() !== 'connected') {
        retried = false
        continue
      }
      // The link moved under the read, or the page has not heard yet that it is gone.
      if (retried || !(isHostNotConnectedError(error) || shouldRetryHostQuery(0, error))) {
        throw error
      }
      retried = true
      await delayUnlessAborted(CUTOVER_RETRY_DELAY_MS, signal)
    }
  }
}
