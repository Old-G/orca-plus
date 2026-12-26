// Custom build (T23, P9): which chats the owner opened himself — the window said so, or he typed the first message.
import { readOwnerOpened } from '../hq-today/hq-stopped-lines'

export type OwnerOpenedSources = {
  /** Of the ids, who a window or a phone said started each. */
  openedBy: (ids: readonly string[]) => ReadonlyMap<string, boolean>
  typedFirst?: (ids: readonly string[]) => Promise<ReadonlySet<string>>
}

export async function ownerOpenedOf(
  ids: readonly string[],
  { openedBy, typedFirst = readOwnerOpened }: OwnerOpenedSources
): Promise<Set<string>> {
  const said = openedBy(ids)
  const unsaid = ids.filter((id) => !said.has(id))
  const typed = unsaid.length > 0 ? await typedFirst(unsaid) : new Set<string>()
  return new Set(ids.filter((id) => said.get(id) ?? typed.has(id)))
}

/** For a screen that asks every few seconds: «his» is kept for good, «not his» until the chat moves. */
export class OwnerOpenedChats {
  private readonly known = new Map<string, { his: boolean; at: number }>()

  async of(
    chats: readonly { sessionId: string; lastActivityAt: number }[],
    sources: OwnerOpenedSources
  ): Promise<string[]> {
    const unread = chats.filter(({ sessionId, lastActivityAt }) => {
      const known = this.known.get(sessionId)
      return !known || (!known.his && known.at !== lastActivityAt)
    })
    const his = await ownerOpenedOf(
      unread.map(({ sessionId }) => sessionId),
      sources
    )
    for (const { sessionId, lastActivityAt } of unread) {
      this.known.set(sessionId, { his: his.has(sessionId), at: lastActivityAt })
    }
    return chats.flatMap(({ sessionId }) => (this.known.get(sessionId)?.his ? [sessionId] : []))
  }
}
