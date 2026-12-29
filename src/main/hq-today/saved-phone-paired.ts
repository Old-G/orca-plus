// Custom build (hq-phone-press): the phone of a press kept over a restart, before the pairings may be read.
import { phonePaired } from '../runtime/rpc/server/runtime-rpc-device-key-registration'
import { mainProcessState } from '../startup/main-process-state'

/** Throws until the pairings are here: «not known yet» must not read as unpaired. */
export function pairingsNow() {
  const registry = mainProcessState.core.runtimeRpc?.getDeviceRegistry()
  if (!registry) {
    throw new Error('The paired phones are not read yet.')
  }
  return registry
}

export const savedPhonePaired = (phone: { deviceId: string; pairedAt: number }): boolean =>
  phonePaired(pairingsNow(), phone.deviceId, phone.pairedAt)
