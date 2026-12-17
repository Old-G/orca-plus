import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  readHeadquarters,
  worksFor,
  needsReview,
  workStatus,
  nextStep,
  type HeadquartersCard
} from '../../../../../shared/hq-headquarters'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'
import { hqChatPicked } from '../hq/hq-chat-ask'
import { openExactBoardChat } from '../hq/hq-open-chat-or-lead-live'
import { HqPlusLogCards, type HqPlusLogContext } from './HqPlusLog'
import { HeadquartersReview } from './HeadquartersReview'
import { HeadquartersAnswers } from './HeadquartersAnswers'
import { HeadquartersChats } from './HeadquartersChats'
import { HeadquartersSources } from './HeadquartersSources'
import { WorkCheckpoint } from './HeadquartersFeed'
import { useHqPlusData } from './use-hq-plus-data'
import { hqPlusChatOfSession } from './hq-plus-chats'
import type { BoardSelection } from './board-selection'

export function BoardReview({
  selection,
  pick,
  items,
  chats,
  ctx,
  show,
  current
}: {
  selection: BoardSelection
  pick: (target: BoardSelection | null) => void
  items: readonly HqPlusLogItem[]
  chats: readonly HqChatItem[]
  ctx: HqPlusLogContext
  show: (key: string) => void
  current: string | null
}) {
  const { room, workId } = selection
  const { feed, error, reload } = useHqPlusData(room)
  const [query, search] = useState('')
  const [all, setAll] = useState(false)
  const snapshot = useMemo(() => readHeadquarters(feed?.headquarters), [feed])
  const cards = snapshot?.room === room ? snapshot.cards : []
  const selected = cards.find((c) => c.workId === workId)
  const rows = worksFor(cards, all || query ? 'Feed' : 'Decisions', query)
  const choose = (card: HeadquartersCard) => {
    hqChatPicked()
    pick({ room, workId: card.workId, lead: card.lead })
  }
  const link = hqPlusChatOfSession(chats, selected?.lead ?? null)
  const changed = selected && selection.lead !== selected.lead
  const lead = selected?.lead
  const workspace = selected?.worktreeId
  const conflict = !!link && !!workspace && link.worktreeId !== workspace
  const open = () => {
    if (!lead || changed || conflict) {
      return
    }
    if (link) {
      show(link.key)
    } else if (workspace) {
      void openExactBoardChat({ worktreeId: workspace, sessionId: lead })
    }
  }
  const ids = new Set(selected?.decisions.map((d) => d.id))
  const decisions = items.filter(
    (item) =>
      item.kind === 'card' &&
      item.open &&
      ids.has(item.id) &&
      item.entry?.workspace === selected?.room
  )
  return (
    <section
      aria-label="Review work"
      className="scrollbar-sleek min-h-0 flex-1 overflow-auto bg-background text-sm text-foreground"
    >
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b bg-background px-2 py-1">
        {workId ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              hqChatPicked()
              pick({ room })
            }}
          >
            All reviews
          </Button>
        ) : (
          <>
            <Button size="sm" variant={!all ? 'secondary' : 'ghost'} onClick={() => setAll(false)}>
              Needs review · {cards.filter(needsReview).length}
            </Button>
            <Button size="sm" variant={all ? 'secondary' : 'ghost'} onClick={() => setAll(true)}>
              All work
            </Button>
          </>
        )}
        <Button
          size="sm"
          className="ml-auto"
          variant="ghost"
          onClick={() => {
            hqChatPicked()
            pick(null)
          }}
        >
          Chat tree
        </Button>
      </header>
      {error || !snapshot || snapshot.room !== room ? (
        <p role="status" className="p-3">
          {error || (feed ? 'Work unavailable.' : 'Loading work…')}
        </p>
      ) : !workId ? (
        <div className="space-y-1 p-2">
          <Input
            placeholder="Find work or project"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {rows.length === 0 && <p className="p-3 text-muted-foreground">No matching work.</p>}
          {rows.map((c) => (
            <Button
              key={c.workId}
              variant="ghost"
              className="h-auto w-full flex-col items-start gap-1 py-3 text-left whitespace-normal"
              onClick={() => choose(c)}
            >
              <span className="text-xs text-muted-foreground">
                {workStatus(c)} · {c.project || c.origin}
              </span>
              <span className="line-clamp-2 wrap-anywhere">{c.title}</span>
              <span className="line-clamp-2 text-xs font-normal wrap-anywhere text-muted-foreground">
                {nextStep(c)}
              </span>
            </Button>
          ))}
        </div>
      ) : !selected ? (
        <p role="status" className="p-3">
          This work is no longer in this room.
        </p>
      ) : (
        <div key={selected.workId}>
          <div className="space-y-2 p-4 pb-0">
            <p className="text-xs text-muted-foreground">
              {workStatus(selected)} · {selected.project || selected.origin}
            </p>
            <h2 className="font-semibold wrap-anywhere">{selected.title}</h2>
            <p className="wrap-anywhere">{nextStep(selected)}</p>
            {changed ? (
              <Button variant="outline" onClick={() => choose(selected)}>
                Review changed lead
              </Button>
            ) : conflict ? (
              <p role="alert">Chat workspace changed. Refresh before reopening.</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {lead && (link || workspace) && (
                  <Button size="sm" variant="outline" onClick={open}>
                    {link ? 'Open chat' : 'Reopen this chat'}
                  </Button>
                )}
                {workspace && lead && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void activateAndRevealWorktree(workspace, {
                        executionHostId:
                          link?.kind === 'chat' ? link.tab.executionHostId : undefined
                      })
                    }
                  >
                    Code
                  </Button>
                )}
                <HeadquartersChats
                  card={selected}
                  items={chats}
                  current={current}
                  onPick={(item) => show(item.key)}
                  onLead={open}
                />
              </div>
            )}
          </div>
          {!changed && !conflict && (
            <>
              <HqPlusLogCards items={decisions} bare ctx={ctx} />
              <div className="px-4 pt-2">
                <HeadquartersAnswers key={selected.workId} card={selected} reload={reload} />
                <HeadquartersReview
                  key={selected.result?.token ?? selected.workId}
                  card={selected}
                  chats={chats}
                  reload={reload}
                />
              </div>
            </>
          )}
          <WorkCheckpoint
            card={{
              ...selected,
              decisions: selected.decisions.filter(
                (d) => !decisions.some((item) => item.id === d.id)
              )
            }}
          >
            <HeadquartersSources key={selected.workId} card={selected} reload={reload} />
          </WorkCheckpoint>
        </div>
      )}
    </section>
  )
}

export function BoardMissingChat({ chatKey, onClose }: { chatKey: string; onClose: () => void }) {
  const [worktreeId, tabId] = chatKey.split('\u0000')
  const sessionId = tabId ? hqChatSessionId(tabId) : null
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      This tab is unavailable.
      {sessionId && worktreeId && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void openExactBoardChat({ worktreeId, sessionId })}
        >
          Reopen this chat
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        Dismiss
      </Button>
    </span>
  )
}
