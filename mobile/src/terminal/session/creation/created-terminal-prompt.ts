import { triggerError } from '../../../platform/haptics/haptics'
import { linkFailureText } from '../../../transport/rpc/phone-send-policy'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import { buildTerminalSendParams } from '../../input-delivery/terminal-send-request'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import type { MobileSessionTerminalCreateOptions } from './mobile-session-terminal-create-request'

/** Types the opening prompt into the terminal just created, and says how that went. */
export function sendCreatedTerminalPrompt(
  client: RpcClient,
  terminal: string,
  deviceToken: Parameters<typeof buildTerminalSendParams>[0]['deviceToken'],
  options: MobileSessionTerminalCreateOptions,
  showToast: (message: string, durationMs?: number) => void
): void {
  void client
    .sendRequest(
      'terminal.send',
      buildTerminalSendParams({
        terminal,
        text: options.initialPrompt ?? '',
        enter: options.enter !== false,
        deviceToken
      })
    )
    .then((response) => {
      if (!response.ok) {
        throw new Error(response.error.message || terminalCreateCopy.sendNotesFailed())
      }
      const result = (response as RpcSuccess).result as { send?: { accepted?: boolean } }
      if (result.send?.accepted === false) {
        throw new Error(terminalCreateCopy.inputLocked())
      }
      showToast(options.successToast ?? terminalCreateCopy.notesSent())
      options.onPromptSent?.()
    })
    .catch((error: unknown) => {
      triggerError()
      showToast(
        linkFailureText(error) ??
          options.errorToast ??
          (error instanceof Error ? error.message : terminalCreateCopy.sendNotesError()),
        1800
      )
    })
}
