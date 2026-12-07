// Router v4 T2: the chat event log keeps `hqChatEventsKeepDays` (default 60); the log itself drops older
// rows on a write, at most every six hours, reading the days from here — no timer of its own.
import type { Store } from '../persistence/loading-store/store'
import { provideChatEventsKeepDays } from '../orca-plus/pulse/pulse-chat-events'

export function registerHqChatEventsRetention(store: Store): void {
  provideChatEventsKeepDays(() => store.getSettings().hqChatEventsKeepDays)
}
