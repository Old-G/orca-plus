// Custom build (headquarters)
import { ChevronDown } from 'lucide-react'
import { openHqRouteChat } from '../pulse-bell/hq-route-reopen'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatOfSession } from './hq-plus-chats'

export function HeadquartersChats({
  card,
  items,
  current,
  onPick,
  onLead
}: {
  card: HeadquartersCard
  items: readonly HqChatItem[]
  current: string | null
  onPick: (item: HqChatItem) => void
  onLead: () => void
}) {
  const others = card.members.flatMap((id) => {
    if (id === card.lead) {
      return []
    }
    const chat = hqPlusChatOfSession(items, id)
    return chat?.kind === 'chat' ? [chat] : []
  })
  const restore =
    card.related?.filter((entry) => !hqPlusChatOfSession(items, entry.sessionId)) ?? []
  if (!others.length && !restore.length) {
    return null
  }
  const lead = hqPlusChatOfSession(items, card.lead)
  return (
    <>
      {card.lead && current && current !== card.lead && (
        <Button size="sm" variant="outline" onClick={onLead}>
          Lead
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost">
            Chats · {others.length + restore.length + Number(!!card.lead)} <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-sm">
          {card.lead && (
            <DropdownMenuItem onSelect={onLead} disabled={current === card.lead}>
              <span className="truncate">
                Lead ·{' '}
                {lead?.kind === 'chat'
                  ? lead.tab.customLabel || lead.tab.label
                  : card.address || 'Work details'}
              </span>
            </DropdownMenuItem>
          )}
          {others.map((chat) => (
            <DropdownMenuItem
              key={chat.key}
              disabled={current === chat.tab.entityId}
              onSelect={() => onPick(chat)}
            >
              <span className="truncate">
                {chat.projectName} · {chat.tab.customLabel || chat.tab.label || chat.tab.entityId}
              </span>
            </DropdownMenuItem>
          ))}
          {restore.map((entry) => (
            <DropdownMenuItem key={entry.sessionId} onSelect={() => void openHqRouteChat(entry)}>
              <span className="truncate">Restore · {entry.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
