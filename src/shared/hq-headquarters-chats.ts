// Custom build (headquarters): the open chats laid over the host's works, on the desktop and the phone.
import type { ConnectorSource } from './connectors/external-conversation-link'
import { byAttention, type HeadquartersSnapshot } from './hq-headquarters'
import { resolveProjectIdentity } from './hq-project-key'

export type OpenWorkChat = {
  room?: string
  session: string
  connectors?: ConnectorSource[]
  title: string
  project: string
  /** The repo's HQ slug, when the screen knows it; the key is looked up by it first. */
  slug?: string
  at: number
  needsOwner: boolean
  group: string
  lead: boolean
}

function projectOfChat(index: HeadquartersSnapshot['projectIndex'], chat: OpenWorkChat) {
  for (const project of [chat.slug, chat.project]) {
    const found = index && resolveProjectIdentity(index, { project, hqProject: index.hqProject })
    if (found) {
      return { projectKey: found.key, projectLabel: found.label }
    }
  }
  return {}
}

export function withOpenChats(snapshot: HeadquartersSnapshot, chats: OpenWorkChat[]) {
  const claimed = new Set(
    snapshot.cards.flatMap((card) => (card.lead ? [card.lead, ...card.members] : card.members))
  )
  const live = new Map(chats.map((item) => [item.session, item]))
  const cards = snapshot.cards.map((card) => {
    const lead = card.lead ? live.get(card.lead) : undefined
    // Why: a worker under an open lead asks its lead, not the owner.
    const asking = (lead ? [lead] : card.members.map((id) => live.get(id))).find(
      (chat) => chat?.needsOwner
    )
    const decisions =
      asking && !card.decisions.length
        ? [
            {
              id: asking.session,
              title: asking === lead ? 'Review the lead chat' : 'Review the chat',
              source: 'Chat'
            }
          ]
        : card.decisions
    if (!lead) {
      return card.members.some((id) => live.has(id)) ? { ...card, chatOpen: true, decisions } : card
    }
    return {
      ...card,
      connectors: lead.connectors,
      at: Math.max(lead.at, card.at),
      closed: false,
      chatOpen: true,
      stopped:
        card.stopped?.closed || (lead.group === 'working' && !card.stopped?.silent)
          ? undefined
          : card.stopped,
      decisions
    }
  })
  for (const chat of chats) {
    if (claimed.has(chat.session)) {
      continue
    }
    claimed.add(chat.session)
    cards.push({
      workId: `chat:${chat.session}`,
      revision: 0,
      lead: chat.session,
      connectors: chat.connectors,
      room: snapshot.room ?? chat.room ?? null,
      project: chat.project,
      ...projectOfChat(snapshot.projectIndex, chat),
      title: chat.title,
      goal: '',
      origin: 'Chat',
      plan: null,
      worktreeId: null,
      address: null,
      members: [chat.session],
      closed: false,
      chatOpen: true,
      review: false,
      state: chat.group === 'done' ? 'done' : chat.group === 'working' ? 'going' : 'idle',
      finished: 0,
      total: 0,
      next: chat.lead ? 'Project lead' : 'Open chat',
      decision: '',
      at: chat.at,
      questions: [],
      decisions: chat.needsOwner
        ? [{ id: chat.session, title: 'Review the chat', source: 'Chat' }]
        : []
    })
  }
  return cards.sort(byAttention)
}
