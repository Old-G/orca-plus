// Custom build (hq-board): which phone may decide on the Mac's cards, and the short pass it answers with.
import { createHmac, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { RpcContext } from '../../runtime/rpc/core'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import type { PulseDb } from '../pulse/pulse-db'

export type PhoneContext = Pick<
  RpcContext,
  'callerScope' | 'clientKind' | 'pairedDeviceId' | 'pairedDeviceParentId' | 'signal'
> & {
  deviceSelf?: Pick<NonNullable<RpcContext['deviceSelf']>, 'currentBoardPhone'>
}

/** The owner's own phone with «Allow Feed approvals» on; null for anyone else. */
export function admitBoardPhone(ctx: PhoneContext, open: () => PulseDb) {
  if (
    ctx.signal?.aborted ||
    ctx.callerScope?.kind !== 'mobile' ||
    ctx.callerScope.delegated ||
    ctx.pairedDeviceParentId ||
    ctx.clientKind !== 'mobile'
  ) {
    return null
  }
  const device = ctx.deviceSelf?.currentBoardPhone?.()
  if (!device || device.deviceId !== ctx.pairedDeviceId) {
    return null
  }
  const db = open()
  const grant = db.boardGrant(device.deviceId, device.pairedAt)
  return grant ? { db, device, grant } : null
}
export type AdmittedPhone = NonNullable<ReturnType<typeof admitBoardPhone>>

const key = randomBytes(32)
export const BOARD_PASS_MS = 3 * 60_000

/** Binds a pass to this phone, its permission and everything in `seen`. */
export function boardPass({ device, grant }: AdmittedPhone, seen: readonly unknown[]): string {
  return createHmac('sha256', key)
    .update(JSON.stringify([device, grant, ...seen]))
    .digest('hex')
}

export function boardPassHolds(
  token: string,
  request: { token: string; expires: number },
  now: number
): boolean {
  return token === request.token && request.expires > now && request.expires <= now + BOARD_PASS_MS
}

/** Whether what the phone was admitted with still stands, for a press that waited since. */
export function phoneStillHolds(
  db: PulseDb,
  { deviceId, pairedAt, grant, expected }: PhoneDecision
): boolean {
  return (
    db.boardGrant(deviceId, pairedAt) === grant &&
    isDeepStrictEqual(db.getDraft(expected.id), expected)
  )
}
