// Custom build (phone-permission): an answer given on a phone reaches the asking chat only while that phone
// may still answer. The rule reads the saved decision each time, so a restart or the Mac's own press
// needs nothing else. Every host that runs chats asks it, with a window or without.
import { existsSync } from 'node:fs'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type {
  OutgoingSentContext,
  PermissionPhone
} from '../../../shared/outgoing-approval/outgoing-sent-context'
import { setSendCondition } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { boardPhonePaired } from '../../runtime/rpc/server/runtime-rpc-device-key-registration'
import { PulseDb, pulseDbPath } from '../pulse/pulse-db'

/** Null while it cannot tell: the paired phones are not read yet. */
export type PhoneMay = (phone: PermissionPhone) => boolean | null

type Pairings = Pick<OrcaRuntimeRpcServer, 'getDeviceRegistry' | 'pairedDevicesSettled'>

export function phoneMayAnswer(
  db: () => Pick<PulseDb, 'boardGrant'>,
  pairings: () => Pairings | null
): PhoneMay {
  return ({ deviceId, pairedAt, grant }) => {
    const registry = pairings()?.getDeviceRegistry()
    if (!registry) {
      return pairings()?.pairedDevicesSettled() ? false : null
    }
    return (
      boardPhonePaired(registry, deviceId, pairedAt) &&
      db().boardGrant(deviceId, pairedAt) === grant
    )
  }
}

export function answerMayGo(
  context: OutgoingSentContext | null | undefined,
  phoneMay: PhoneMay
): boolean | null {
  return context?.permissionPhone ? phoneMay(context.permissionPhone) : true
}

/** The chat's queue asks this as it takes the answer; one it cannot tell about waits there. */
export function guardAnswer(operationId: string, mayGo: (() => boolean | null) | null): void {
  setSendCondition(
    operationId,
    mayGo &&
      (() => {
        const may = mayGo()
        if (may === null) {
          throw new Error('The paired phones are not read yet.')
        }
        return may
      })
  )
}

export function guardSavedAnswers(
  db: Pick<PulseDb, 'listPhonePermissions' | 'listDecisions'>,
  phoneMay: PhoneMay
): number {
  const saved = db.listPhonePermissions()
  for (const { draftId, sentContext } of saved) {
    if (draftId && sentContext?.permissionDeliveryId) {
      guardAnswer(sentContext.permissionDeliveryId, () =>
        answerMayGo(
          db.listDecisions({ kind: 'approval', draftId, limit: 1 })[0]?.sentContext,
          phoneMay
        )
      )
    }
  }
  return saved.length
}

/** At the start of a host, before its chats take messages: answers the last run left in their queues. */
export function guardSavedAnswersAtStart(pairings: () => Pairings | null): void {
  try {
    const path = pulseDbPath(getAppEnvironment().getPath('userData'))
    if (!existsSync(path)) {
      return
    }
    const db = new PulseDb(path)
    if (
      guardSavedAnswers(
        db,
        phoneMayAnswer(() => db, pairings)
      ) === 0
    ) {
      db.close()
    }
  } catch (error) {
    console.warn('[agent-permission] saved phone answers could not be read at start:', error)
  }
}
