// Custom build (approve-judge): held calls a model reads now, before they have a card. Why apart from the gate:
// the HQ journal reads pending drafts itself, and a request it writes meanwhile would stay open in the feed
// after the model let the call through.
export const callsBeingRead = new Set<string>()
