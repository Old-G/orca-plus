// Why a message got no chat of its own: one short code for the log, one sentence for the card.
// No runtime imports: the renderer and main both read it.

const STOPS = {
  'router-off': { text: 'the router is off' },
  manual: { text: 'the router is in Manual' },
  'auto-off': { text: 'starting project chats by itself is off' },
  'review-off': { text: 'the HQ review is off' },
  'too-old': { text: 'the message is older than the HQ review window' },
  'hq-moved': { text: 'the HQ folder changed meanwhile' },
  'source-changed': { text: 'the message changed at its source' },
  handled: { text: 'the message was already handled' },
  secret: { text: 'the message may hold a secret' },
  unverified: { text: 'its room could not be verified', retry: true },
  'no-workspace': { text: 'the project has no local workspace' },
  'project-unsure': { text: 'the project is not confirmed by the message' },
  'hq-repo': { text: 'it points at HQ itself, not a project' },
  'lead-permission': {
    text: 'the project lead is not in Auto mode, so it takes no incoming messages'
  },
  'lead-not-ready': { text: 'the project lead is not ready', retry: true },
  'lead-opening': { text: 'the project lead is still opening', retry: true },
  'lead-unconfirmed': { text: 'the project lead has not confirmed its first message', retry: true },
  'several-leads': { text: 'the project has several open leads' },
  'tabs-unavailable': { text: 'the open chats could not be read', retry: true },
  launch: { text: 'the new chat did not open', retry: true },
  'launch-elsewhere': { text: 'the new chat opened in a wrong place' },
  permission: { text: 'Auto mode could not be set on the new chat' },
  changed: { text: 'the message or its destination changed meanwhile' },
  'chat-closed': { text: 'the HQ chat closed meanwhile', retry: true },
  'phone-unpaired': { text: 'the phone that sent it is no longer paired with the Mac' },
  refused: { text: 'the chat did not take the message', retry: true },
  'new-chat-refused': { text: 'the new chat did not take the message' },
  rejected: { text: 'the chat gave the message back' },
  error: { text: 'an unexpected error' }
} satisfies Record<string, { text: string; retry?: true }>

export type HqRouterStop = keyof typeof STOPS

export function readHqRouterStop(raw: unknown): HqRouterStop | null {
  return typeof raw === 'string' && Object.hasOwn(STOPS, raw) ? (raw as HqRouterStop) : null
}

/** Only a stop with nothing submitted and no chat left behind may be tried again by itself. */
export function hqRouterStopRetries(stop: HqRouterStop): boolean {
  return 'retry' in STOPS[stop]
}

export function hqRouterStopLine(stop: HqRouterStop): string {
  return `No chat took it: ${STOPS[stop].text}.`
}
