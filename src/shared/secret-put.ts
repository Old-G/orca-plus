// Custom build (secret-put, C6 28.11): `orca secret put <NAME> [--project <slug>]` — an agent asks
// for a secret, the owner types it into an Orca+ window, the value goes straight into the project's
// `.env`. The agent gets back only written / cancelled: the value never crosses the RPC, the CLI's
// output, the journal or a chat. Only the renderer's answer over IPC carries it, to the file write.

/** Env names the CLI and the window accept: shell-safe, so the line is `NAME=value`. */
export const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

/** How long the window waits for the owner before the agent hears `timeout`. */
export const SECRET_PUT_WAIT_MS = 10 * 60_000

/** Longest value the window accepts; a pasted file is a mistake, not a secret. */
export const SECRET_VALUE_MAX_LENGTH = 16_384

/** What main shows in the window. No value here: the window starts empty. */
export type SecretPutPrompt = {
  requestId: string
  name: string
  project: string
  /** The file that will be written (a `.env` link's target), for the owner to see. */
  envPath: string
  /** True when the file already has this name: saving replaces its value. */
  replaces: boolean
  /** The chat that asked, when Orca+ knows it. */
  askedBy: string | null
}

/** The window's answer. `value` is set only on save; cancel sends none. */
export type SecretPutAnswer =
  | { requestId: string; value: string }
  | { requestId: string; cancelled: true }

export type SecretPutStatus = 'written' | 'cancelled' | 'timeout'

/** What the agent gets: never the value. */
export type SecretPutResult = {
  status: SecretPutStatus
  name: string
  project: string
  /** Set when written: the file the line went to. */
  envPath?: string
  /** Set when written: an existing line was replaced (true) or a new one added. */
  replaced?: boolean
}

/** Why a value is refused before anything is written. The message never quotes the value. */
export function secretValueProblem(value: string): string | null {
  if (value.length === 0) {
    return 'The value is empty.'
  }
  if (value.length > SECRET_VALUE_MAX_LENGTH) {
    return `The value is longer than ${SECRET_VALUE_MAX_LENGTH} characters.`
  }
  if (/[\r\n\0]/.test(value)) {
    return 'The value has a line break or a NUL character; .env holds one line per name.'
  }
  return null
}
