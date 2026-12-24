// Custom build (hq-plus-phone): what every row of HQ+'s phone feed reaches for — the Mac, the chat
// behind a row, a project's colour, and the screen's sheets a button opens.
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqSpace } from '../../../src/shared/hq-spaces'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HqpCardSettling } from './hqp-card-settling'

export type HqpFeedContext = {
  client: RpcClient | null
  /** HQ's folder on the Mac: the caller a thread message comes from. */
  hqPath: string | null
  chatOf: (sessionId: string | null) => HqChatWireItem | null
  colorOf: (project: string | null) => string | null
  openChat: (chat: HqChatWireItem) => void
  /** The link sheet: Orca browser, Safari, Copy link. */
  openLink: (url: string) => void
  openReport: (path: string) => void
  onChanged: () => void
  /** One for the whole screen: a decided card leaves every view before the Mac answers. */
  settling?: HqpCardSettling
  /** Set on the Board: the held messages the Mac lists for this phone; the Board says itself when it may not. */
  outbox?: { listed: ReadonlySet<string> }
  /** The workspaces, for a message about to leave through another one's messenger. */
  spaces?: readonly HqSpace[]
}
