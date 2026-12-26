// Custom build (P7b): the owner's Done and its undoing from the phone. A press is never sent twice by itself:
// after a lost answer the tasks stay busy until the Mac's next read shows what it wrote down.
import { useEffect, useRef, useState } from 'react'
import * as z from 'zod'
import type { HqProgressTask } from '../../../src/shared/hq-progress'
import { errorText } from '../hq/use-mobile-hq-poll'
import { isSendRefusedOffline } from '../transport/rpc/phone-send-policy'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'

const workDone = defineRpcOperation({
  name: 'hq-progress.done',
  method: 'hq.workDone',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-progress-done', z.object({ changed: z.number() }))
})
const workReturn = defineRpcOperation({
  name: 'hq-progress.return',
  method: 'hq.workReturn',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-progress-return', z.object({ returned: z.number() }))
})

type Tasks = readonly HqProgressTask[]
export type HqProgressDoneSaid =
  | { kind: 'failed'; reason: string }
  | { kind: 'changed'; count: number }
  | { kind: 'unconfirmed' }

const ON_ITS_WAY = Symbol('on its way')
const NONE: ReadonlyMap<string, unknown> = new Map()

export function useMobileHqProgressDone({
  client,
  read,
  refresh
}: {
  client: RpcClient | null
  /** The last good read: a new object each time, the same one after a failed reread. */
  read: object | null
  refresh: () => void
}): {
  busy: ReadonlySet<string>
  said: HqProgressDoneSaid | null
  hush: () => void
  done: (tasks: Tasks) => void
  giveBack: (tasks: Tasks) => void
} {
  /** By task: the read its answer came over, or that the answer has not come. */
  const [held, setHeld] = useState(NONE)
  const [said, setSaid] = useState<{ what: HqProgressDoneSaid; over: object | null } | null>(null)
  const sending = useRef(new Set<string>())
  const now = useRef({ client, read, refresh })
  useEffect(() => {
    now.current = { client, read, refresh }
  }, [client, read, refresh])
  useEffect(() => {
    sending.current = new Set()
    setHeld(NONE)
    setSaid(null)
  }, [client])

  const busy = new Set(
    [...held].flatMap(([key, over]) => (over === ON_ITS_WAY || over === read ? [key] : []))
  )

  const press = async (
    tasks: Tasks,
    send: (to: RpcClient) => Promise<HqProgressDoneSaid | null>
  ): Promise<void> => {
    const keys = tasks.map(({ key }) => key)
    const mine = sending.current
    if (!client || keys.some((key) => mine.has(key) || busy.has(key))) {
      return
    }
    const hold = (over: unknown): void =>
      setHeld((last) => new Map([...last, ...keys.map((key) => [key, over] as const)]))
    keys.forEach((key) => mine.add(key))
    hold(ON_ITS_WAY)
    setSaid(null)
    let what: HqProgressDoneSaid | null
    try {
      what = await send(client)
    } catch (error) {
      what =
        error instanceof RpcRefusedError || isSendRefusedOffline(error)
          ? { kind: 'failed', reason: errorText(error) }
          : { kind: 'unconfirmed' }
    }
    keys.forEach((key) => mine.delete(key))
    if (now.current.client !== client) {
      return
    }
    const over = now.current.read
    // Why null: a refusal wrote nothing, so there is no read to wait for.
    hold(what?.kind === 'failed' ? null : over)
    setSaid(what && { what, over })
    now.current.refresh()
  }

  return {
    busy,
    said: said?.what.kind === 'unconfirmed' && said.over !== read ? null : (said?.what ?? null),
    hush: () => setSaid(null),
    done: (tasks) =>
      void press(tasks, async (to) => {
        const { changed } = await runRpcOperation(to, workDone, {
          tasks: tasks.map((task) => task.press)
        })
        return changed > 0 ? { kind: 'changed', count: changed } : null
      }),
    giveBack: (tasks) =>
      void press(tasks, async (to) => {
        await runRpcOperation(to, workReturn, {
          acceptedIds: tasks.flatMap((task) => task.press.seen ?? [])
        })
        return null
      })
  }
}
