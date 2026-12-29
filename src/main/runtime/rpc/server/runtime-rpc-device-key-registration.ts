import type {
  RegisterDeviceKeyParams,
  RegisterDeviceKeyResult
} from '../../../../shared/remote-runtime/pairing/device-key-registration-contract'
import {
  sanitizeDeviceLabel,
  verifyDeviceProof
} from '../../../../shared/remote-runtime/pairing/device-key-proof'
import { findPairing, type DeviceEntry } from './pairing/device-entry'
import type { DeviceRegistry } from './pairing/device-registry'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'

/** Fork the installation's token row; possession proof binds to this socket's v2 transcript and cannot be replayed elsewhere. */
export function registerSocketDeviceKey(
  registry: DeviceRegistry,
  socket: AuthenticatedMobileSocket,
  params: RegisterDeviceKeyParams,
  onMobileRegistered?: () => void
): RegisterDeviceKeyResult {
  if (!socket.transcriptHashB64) {
    throw new Error('device_key_requires_e2ee_v2')
  }
  if (
    !verifyDeviceProof({
      devicePublicKeyB64: params.devicePublicKeyB64,
      deviceProofB64: params.deviceProofB64,
      purpose: 'register',
      transcriptHashB64: socket.transcriptHashB64
    })
  ) {
    throw new Error('bad_proof')
  }
  const legacy = registry.resolveAuthenticatedPrincipal(socket.device)
  if (!legacy) {
    throw new Error('unauthorized')
  }
  const refresh =
    legacy.scope === 'mobile' &&
    legacy.credentialKind === 'device-key' &&
    legacy.parentDeviceId === undefined &&
    legacy.ephemeral !== true
  if (refresh && legacy.devicePublicKeyB64 !== params.devicePublicKeyB64) {
    throw new Error('bad_proof')
  }
  const entry = refresh
    ? legacy
    : registry.forkDeviceKey(
        legacy.deviceId,
        params.devicePublicKeyB64,
        sanitizeDeviceLabel(params.deviceLabel, legacy.name),
        { ephemeral: params.ephemeral === true }
      )
  if (legacy.scope === 'mobile') {
    registry.refreshMobileDeviceLabel(entry.deviceId, params.deviceLabel)
    if (!refresh) {
      onMobileRegistered?.()
    }
  }
  return { deviceId: entry.deviceId, credentialRevision: entry.credentialRevision ?? 0 }
}

const isBoardPhone = (device: DeviceEntry): boolean =>
  device.scope === 'mobile' &&
  !device.parentDeviceId &&
  !device.ephemeral &&
  !device.delegatedBrowser &&
  device.lastSeenAt > 0

const pairingNow = (
  registry: DeviceRegistry | null | undefined,
  deviceId: string,
  pairedAt: number
): DeviceEntry | null =>
  registry ? findPairing(registry.listDevices({ fresh: true }), deviceId, pairedAt) : null

/** Whether the phone of a press that waited is still paired, by the same pairing; false with no list. */
export const phonePaired = (...pairing: Parameters<typeof pairingNow>): boolean =>
  pairingNow(...pairing)?.scope === 'mobile'

/** The same of a phone that may answer Feed approvals. */
export function boardPhonePaired(
  registry: DeviceRegistry | null | undefined,
  deviceId: string,
  pairedAt: number
): boolean {
  const device = pairingNow(registry, deviceId, pairedAt)
  return !!device && isBoardPhone(device)
}

export function boardPhone(registry: DeviceRegistry, socket: AuthenticatedMobileSocket) {
  return () => {
    const auth = socket.device
    if (auth.botShare || auth.teammateView || socket.ws.readyState !== 1) {
      return null
    }
    const live = registry.resolveAuthenticatedPrincipal(auth)
    if (!live || !isBoardPhone(live)) {
      return null
    }
    return {
      deviceId: live.deviceId,
      pairedAt: live.pairedAt,
      revision: live.credentialRevision ?? 0
    }
  }
}
