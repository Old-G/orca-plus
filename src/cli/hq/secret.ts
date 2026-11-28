// Custom build (secret-put, C6): `orca secret put` over `hq.secretPut`. The params carry the name and
// the project only; the value never reaches this process.
import { SECRET_PUT_WAIT_MS, type SecretPutResult } from '../../shared/secret-put'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'

/** The window waits SECRET_PUT_WAIT_MS; the call waits a minute longer to hear its timeout. */
const SECRET_PUT_CALL_TIMEOUT_MS = SECRET_PUT_WAIT_MS + 60_000

export function formatSecretPut(result: SecretPutResult): string {
  switch (result.status) {
    case 'written':
      return `${result.name}: written to ${result.envPath} (${result.replaced ? 'replaced' : 'added'}) for ${result.project}`
    case 'cancelled':
      return `${result.name}: cancelled by the owner; nothing was written`
    case 'timeout':
      return `${result.name}: no answer in ${SECRET_PUT_WAIT_MS / 60_000} minutes; nothing was written`
  }
}

export const SECRET_HANDLERS: Record<string, CommandHandler> = {
  'secret put': async ({ flags, client, json }) => {
    const result = await client.call<SecretPutResult>(
      'hq.secretPut',
      {
        name: getRequiredStringFlag(flags, 'name'),
        project: getOptionalStringFlag(flags, 'project'),
        callerSessionId: process.env.ORCA_AGENT_SESSION_ID || undefined,
        callerWorktreeId:
          process.env.ORCA_WORKTREE_ID || process.env.ORCA_WORKSPACE_ID || undefined,
        callerCwd: process.cwd()
      },
      { timeoutMs: SECRET_PUT_CALL_TIMEOUT_MS }
    )
    printResult(result, json, formatSecretPut)
  }
}
