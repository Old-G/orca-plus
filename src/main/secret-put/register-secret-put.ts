// Custom build (secret-put, C6): wires `hq.secretPut` to the settings (HQ folder), the journal (which
// project the asking chat works in) and the main window's prompt.
import type { Store } from '../persistence/loading-store/store'
import { getHqJournalService } from '../hq-journal/hq-journal-service'
import {
  createSecretPutService,
  provideSecretPutService,
  type SecretPutCaller
} from './secret-put-service'
import { askOwnerForSecret, registerSecretPutWindowBridge } from './secret-put-window-bridge'

export function registerSecretPut(store: Store): void {
  registerSecretPutWindowBridge()
  const whoami = async (caller: SecretPutCaller) =>
    (await getHqJournalService()?.whoami({
      sessionId: caller.callerSessionId,
      worktreeId: caller.callerWorktreeId,
      cwd: caller.callerCwd
    })) ?? null
  provideSecretPutService(
    createSecretPutService({
      hqPath: () => store.getSettings().hqPath ?? null,
      projectOfCaller: async (caller) => (await whoami(caller))?.project ?? null,
      askerOf: async (caller) => {
        const me = await whoami(caller)
        return me?.address ?? me?.sessionId ?? null
      },
      ask: (prompt) => askOwnerForSecret(prompt)
    })
  )
}
