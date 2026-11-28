// Custom build (secret-put, C6): the secret window's side of `orca secret put`. main shows a prompt,
// the window answers once; the value travels only in `answer`, straight to main's `.env` write.
import type { SecretPutAnswer, SecretPutPrompt } from '../../shared/secret-put'

export type SecretPutApi = {
  onPrompt: (callback: (prompt: SecretPutPrompt) => void) => () => void
  /** main took the prompt back (timeout, the agent's call ended). */
  onClose: (callback: (requestId: string) => void) => () => void
  /** False when main no longer waits for this request. */
  answer: (answer: SecretPutAnswer) => Promise<boolean>
}
