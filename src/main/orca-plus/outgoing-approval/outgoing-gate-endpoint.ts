// Custom build (outgoing-approval): tells native-chat children where the hook server's endpoint file is.
// Why a separate variable: ORCA_AGENT_HOOK_ENDPOINT in a pane-less child would make the status hook spool.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ORCA_OUTGOING_GATE_ENDPOINT_ENV,
  OUTGOING_GATE_OWNER_MARKER
} from './outgoing-gate-hook-script'

let readEndpointPath: (() => string | null) | null = null

export function bindOutgoingGateEndpoint(read: (() => string | null) | null): void {
  readEndpointPath = read
}

export function outgoingGateChildEnv(): Record<string, string> {
  const path = readEndpointPath?.()
  return path ? { [ORCA_OUTGOING_GATE_ENDPOINT_ENV]: path } : {}
}

/** Why: the shared hook denies a missing gate route only under an Orca+ that left this marker. */
export function markOutgoingGateOwner(userDataPath: string): void {
  try {
    const hooksDir = join(userDataPath, 'agent-hooks')
    mkdirSync(hooksDir, { recursive: true })
    writeFileSync(join(hooksDir, OUTGOING_GATE_OWNER_MARKER), '')
  } catch (error) {
    console.warn('[outgoing-approval] gate owner marker not written:', error)
  }
}
