// Custom build (headquarters): only the open work subscribes to the existing bot and worker feeds.
import { useState, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useOrchestrationSessionsWorkers } from '@/lib/orchestration-session-workers'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { useBotChatItems } from '../../bots/items/list/use-bot-items'
import type { Bot } from '../../../../../shared/bot-types'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { reviewActions, type ReviewCommand } from '../../../../../shared/hq-work-review'
import type { HqChatItem } from '../hq/hq-chat-list'

function LinkedItems({ bot, session }: { bot: Bot; session: string }) {
  const { read, failed, landed } = useBotChatItems(bot, [session])
  if (failed || !landed) {
    return <p>{failed ? 'Bot items unavailable' : 'Checking bot items…'}</p>
  }
  return (
    <div className="space-y-1 text-xs">
      <strong>{bot.name}</strong>
      {read?.items
        .filter((item) => item.chat.id === session)
        .map((item) => (
          <p key={item.uid}>
            #{item.number} · {item.status} · {item.title}
          </p>
        ))}
    </div>
  )
}

export function WorkAgents({ item }: { item: Extract<HqChatItem, { kind: 'chat' }> }) {
  const host = item.tab.executionHostId
  const bot = useBotForChatTab(item.worktreeId, host)
  const environment = useAppStore((s) => runtimeEnvironmentIdOrLocalUnlessTwin(s, item.worktreeId))
  const target = useMemo(
    () =>
      host ? ipcOrRuntimeTargetForHostId(host) : runtimeTargetForOwnerEnvironment(environment),
    [host, environment]
  )
  const session = item.tab.entityId
  const workers = useOrchestrationSessionsWorkers(
    target ?? { kind: 'local' },
    target ? [session] : [],
    { visible: true }
  ).get(session)
  return (
    <>
      {bot && <LinkedItems bot={bot} session={session} />}
      {workers?.map((w) => (
        <div key={w.dispatchId} className="text-xs">
          <strong>{w.title}</strong> · {w.pendingQuestion ? 'Question' : w.state}
          <p className="text-muted-foreground">{w.summary || w.progressNote}</p>
        </div>
      ))}
    </>
  )
}
const label = {
  accept: 'Accept scope',
  decline: 'Decline',
  report: 'Record evidence',
  verify: 'Mark verified',
  revise: 'Request changes'
}
export function HeadquartersReview({
  card,
  reload,
  chats
}: {
  card: HeadquartersCard
  reload: () => void
  chats: readonly HqChatItem[]
}) {
  const { room, result } = card
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (!result || !room) {
    return null
  }
  const review = window.api.pulseBell.reviewWork
  const actions = reviewActions(result)
  const candidates = chats.flatMap((item) =>
    item.kind === 'chat' &&
    item.tab.entityId !== card.lead &&
    card.members.includes(item.tab.entityId)
      ? [
          {
            id: item.tab.entityId,
            title: item.tab.customLabel || item.tab.label,
            project: item.projectName
          }
        ]
      : []
  )
  const apply = async (action: ReviewCommand['action'], successor?: string) => {
    if (!review) {
      return
    }
    setPending(true)
    try {
      const saved = await review({
        workId: card.workId,
        room,
        token: result.token,
        action,
        note,
        successor
      })
      if (!saved) {
        setError('The work changed. Review the latest version.')
      }
      reload()
    } catch {
      setError('Could not save the review. Refresh and retry.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="space-y-2 border-t pt-3 text-xs">
      <strong>
        Local review · {result.phase} · Attempt {result.attempt}
      </strong>
      {result.stale && <p>The work changed after this review.</p>}
      {result.reason && <p>{result.reason}</p>}
      {result.scope && <p>Scope · {result.scope}</p>}
      {result.evidence && <p>Evidence · {result.evidence}</p>}
      {review && actions.length > 0 && (
        <>
          <p className="text-muted-foreground">
            Record a decision in HQ only. Nothing will be sent or run.
          </p>
          <Input
            value={note}
            maxLength={1000}
            aria-label="Review note"
            placeholder={
              result.stale
                ? 'Reason for changes'
                : result.phase === 'proposed'
                  ? 'Scope and limits, or reason to decline'
                  : result.phase === 'accepted'
                    ? 'Evidence or reason for changes'
                    : 'Reason for changes'
            }
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                key={action}
                variant="outline"
                size="sm"
                disabled={pending || (action === 'verify' ? !!note.trim() : !note.trim())}
                onClick={() => void apply(action)}
              >
                {label[action]}
              </Button>
            ))}
          </div>
          {actions.includes('revise') && candidates.length > 0 && (
            <details>
              <summary className="cursor-pointer">Change review lead</summary>
              <p className="py-2">
                Enter a reason above. Start a new attempt with a related chat. Original questions
                stay with their senders.
              </p>
              {candidates.map((target) => (
                <Button
                  key={target.id}
                  className="max-w-full"
                  variant="outline"
                  size="sm"
                  disabled={pending || !note.trim()}
                  onClick={() => void apply('revise', target.id)}
                >
                  <span className="truncate">
                    Assign · {target.project} · {target.title}
                  </span>
                </Button>
              ))}
            </details>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  )
}
