// Custom build (oge-view): what OGE, running beside Orca+, answers about the open incoming cards.

/** `exact`: a record names the chat; `hint`: a guess; `sort`: OGE knows nobody. */
export type OgeHint = {
  trust: 'exact' | 'hint' | 'sort'
  chat: string | null
  name: string | null
  /** The known work no open chat carries on: `chat` is closed, so it is nobody's address. */
  work?: string
}
/** By the card's inbox id. */
export type OgeHints = Record<string, OgeHint>

/** Whether the talk asks for work; only carried for now, nothing is hidden by it. */
export type OgeNeeds = 'work' | 'talk' | 'unsure'
/** One conversation, by the inbox ids of its cards. */
export type OgeTalk = { id: string; cards: string[]; needs: OgeNeeds }

/** Why the cards are shown the old way although the switch says `oge`. */
export type OgeWhy = 'no-file' | 'broken' | 'old-format' | 'stale' | 'not-reading'
export type OgeAnswer = { ok: true; hints: OgeHints; talks: OgeTalk[] } | { ok: false; why: OgeWhy }

/** What Orca+ itself knows of a chat; null: it has no record of it. */
export type OgeChatOpen = (chat: string) => boolean | null

/** When a card last grew; without OGE's view, when it came. */
export const ogeLastAt = (item: { createdAt: number; engine?: OgeCardEngine }): number =>
  item.engine?.lastAt ?? item.createdAt

/** On a card drawn by OGE's answer: every open card it stands for (itself included), as it was seen. */
export type OgeCardEngine = {
  kind: 'oge'
  members: { id: string; refId: string | null }[]
  chat: string | null
  /** null: OGE has not named an address yet. */
  trust: OgeHint['trust'] | null
  needs: OgeNeeds
  /** The known work whose chat is closed: the card offers a new chat for it. */
  work?: string
  /** Orca+ knows `chat` is closed: it is not the card's address. */
  closed?: true
  /** When the newest of its messages came, ms: the card's place in a list. */
  lastAt?: number
}
