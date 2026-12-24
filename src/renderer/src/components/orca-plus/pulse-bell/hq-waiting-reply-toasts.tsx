// Custom build (hq-reply-approve): «Анна replied» pops bottom-right with her words; the chat that asked
// is picked, and the owner sends the answer there — or to any chat of any project — with a note,
// skips it, or leaves it in the bell for later. One card per answer: a DM message can answer several
// chats waiting on her, and each stays on the card until it is sent or skipped.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { useEffect, useState } from 'react'
import { ExternalLink, MessageSquareReply } from 'lucide-react'
import { toast } from 'sonner'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { resolveAgentSessionTabTitle } from '../../tab-bar/model/tab-bar-item-model'
import { hqWaitingReplyPrompt } from '../../../../../shared/hq-waiting-replies'
import { comebackToastIds, showMeasuredCustomToast } from '../measured-custom-toast'
import {
  dropDoubleClick,
  heldHqDrafts,
  hqInboxCardId,
  isHqCardSettling,
  onHqCardSettling,
  settleHqCard,
  useHqCardSettleError
} from '../hq-plus/hq-card-settling'
import { HqCardToChatButton } from '../hq-plus/HqCardToChatButton'
import { HqRouteForm } from './HqRouteForm'
import { hqRouteTargetFor } from './hq-intake-toasts'
import { NOT_SENT } from './hq-route-delivery'
import type { HqRouteTarget } from './hq-route-send'
import { sendHqWaitingReplyTo, skipHqWaitingReply } from './hq-waiting-reply-reservation'
import {
  HQ_ROUTE_NEW_CHAT,
  hqRepoOfWorktree,
  hqRouteChatValue,
  type HqRouteChat
} from './hq-route-targets'

// Why: a burst (answers that came while Orca+ was closed) must not wall the screen.
const MAX_SHOWN = 3

type Target = { itemId: string; ref: HqWaitingReplyRef }

export type HqWaitingReplyToastMemory = {
  /** Shown cards by answer, with the item ids each one was last drawn with. */
  shown: Map<string, string>
  seen: Set<string>
  /** Put off with Later: it stays in the bell and does not pop again. */
  later: Set<string>
  /** The last inbox seen, so a card put off with Later lets a queued one pop. */
  items: readonly PulseInboxItem[]
}

export function createHqWaitingReplyToastMemory(): HqWaitingReplyToastMemory {
  return { shown: new Map(), seen: new Set(), later: new Set(), items: [] }
}

const popups = comebackToastIds('waiting-reply-toast')

/** Custom build (hq-plus-instant): the owner's picks, by item, kept until the send is taken. */
const answerDrafts = heldHqDrafts<{ repoId: string | null; chat: string; note: string }>()

function chatTitle(ref: HqWaitingReplyRef): string {
  const state = useAppStore.getState()
  const tabId = ref.sessionId ? structuredAgentSessionTabId(ref.sessionId) : null
  const tab = ref.worktreeId
    ? state.unifiedTabsByWorktree[ref.worktreeId]?.find((entry) => entry.id === tabId)
    : undefined
  const title = tab
    ? resolveAgentSessionTabTitle(tab, null, state.settings?.tabAutoGenerateTitle === true)
    : null
  return `${title ?? 'Chat'} — «${ref.question}»`
}

/** The chats that asked, offered first whatever project is picked. */
function askingChats(targets: readonly Target[]): HqRouteChat[] {
  return targets.flatMap((target) =>
    target.ref.sessionId && target.ref.worktreeId
      ? [
          {
            sessionId: target.ref.sessionId,
            worktreeId: target.ref.worktreeId,
            title: chatTitle(target.ref),
            lastAt: target.ref.askedAt
          }
        ]
      : []
  )
}

// Custom build (hq-reply-source-link): where it was said, to read it in its context.
function OpenSourceButton({ link }: { link: string }): React.JSX.Element {
  const label = link.includes('clickup.com')
    ? translate('auto.hqWaitingReply.openClickUp', 'Open in ClickUp')
    : translate('auto.hqWaitingReply.openSlack', 'Open in Slack')
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      title={label}
      aria-label={label}
      onClick={() => void window.api.shell.openUrl(link)}
    >
      <ExternalLink />
    </Button>
  )
}

function HqWaitingReplyToast({
  targets,
  item,
  onLater,
  onRefused
}: {
  targets: Target[]
  item: PulseInboxItem | null
  onLater: () => void
  /** The chat did not take the answer, or has not said so yet: the popup is due again. */
  onRefused: () => void
}): React.JSX.Element | null {
  const first = targets[0]?.ref
  const asking = askingChats(targets)
  const [portal, setPortal] = useState<HTMLDivElement | null>(null)
  const [kept] = useState(
    () => targets.map((target) => answerDrafts.read(target.itemId)).find(Boolean) ?? null
  )
  const failure = useHqCardSettleError(targets.map((target) => hqInboxCardId(target.itemId)))
  const [repoId, setRepoId] = useState<string | null>(() =>
    kept ? kept.repoId : first ? hqRepoOfWorktree(useAppStore.getState(), first.worktreeId) : null
  )
  const [chat, setChat] = useState<string>(
    () => kept?.chat ?? (asking[0] ? hqRouteChatValue(asking[0].sessionId) : HQ_ROUTE_NEW_CHAT)
  )
  const [note, setNote] = useState(kept?.note ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(
    () => targets.forEach(({ itemId }) => answerDrafts.follow(itemId, { repoId, chat, note })),
    [targets, repoId, chat, note]
  )
  if (!first) {
    return null
  }
  const run = (work: () => Promise<unknown>): void => {
    setBusy(true)
    void work()
      .catch((error: unknown) => console.warn('[waiting-reply] toast action failed:', error))
      .finally(() => setBusy(false))
  }
  const send = (): void => {
    const sessionId = chat.replace(/^chat:/, '')
    const asked = targets.find((target) => target.ref.sessionId === sessionId)
    const pinned = asking.find((entry) => entry.sessionId === sessionId)
    const target: HqRouteTarget | null = pinned
      ? { kind: 'chat', chat: pinned }
      : hqRouteTargetFor(repoId, chat, `${first.author}: ${first.question}`.slice(0, 60))
    if (!target) {
      toast.error(translate('auto.hqIntake.noTarget', 'Pick a project and a chat first'))
      return
    }
    const { itemId, ref } = asked ?? targets[0]
    const prompt = hqWaitingReplyPrompt(
      {
        id: ref.waitingId,
        title: ref.question,
        questionLink: ref.questionLink,
        replyLink: ref.replyLink,
        reply: ref.reply,
        replyAuthor: ref.author,
        project: ref.project,
        nextAction: ref.nextAction
      },
      { note, askedElsewhere: !asked }
    )
    answerDrafts.keep(itemId, { repoId, chat, note })
    // Custom build (hq-plus-instant): this question leaves on the click; the others the answer may
    // also answer pop as their own card.
    settleHqCard(
      hqInboxCardId(itemId),
      async () => {
        let reason = translate(
          'auto.hqWaitingReply.notSent',
          'The answer was not sent to the chat.'
        )
        // Why (Codex 04.12): Pass, Reopen or New chat may be delivering this answer; one chat takes it.
        const { sent } = await sendHqWaitingReplyTo(ref, target, prompt, (said) => {
          reason = said
        }).catch((error: unknown) => {
          reason = String(error)
          toast.error(reason)
          return NOT_SENT
        })
        if (!sent) {
          return { ok: false, message: reason }
        }
        answerDrafts.drop(itemId)
        return { ok: true }
      },
      { onFailed: onRefused, onOverdue: onRefused }
    )
  }
  const skipAll = (): Promise<unknown> =>
    Promise.all(targets.map((target) => skipHqWaitingReply(target.ref)))
  return (
    <div
      ref={setPortal}
      role="alertdialog"
      onClickCapture={dropDoubleClick}
      aria-label={translate('auto.hqWaitingReply.title', '{{name}} replied', {
        name: first.author
      })}
      className="flex w-[var(--width)] max-w-[calc(100vw-32px)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xs"
    >
      <div className="flex items-start gap-2">
        <MessageSquareReply
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {translate('auto.hqWaitingReply.title', '{{name}} replied', { name: first.author })}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[first.project, `«${first.question}»`].filter(Boolean).join(' · ')}
          </p>
        </div>
        {first.link ? <OpenSourceButton link={first.link} /> : null}
      </div>
      <p className="line-clamp-5 text-xs whitespace-pre-line text-muted-foreground">
        {first.reply}
      </p>
      <HqRouteForm
        repoId={repoId}
        onRepoChange={(next) => {
          setRepoId(next)
          setChat(HQ_ROUTE_NEW_CHAT)
        }}
        chat={chat}
        onChatChange={setChat}
        note={note}
        onNoteChange={setNote}
        pinned={{
          label: translate('auto.hqWaitingReply.asking', 'Waiting for this answer'),
          chats: asking
        }}
        disabled={busy}
        portal={portal}
      />
      {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
      <div className="flex flex-wrap justify-end gap-1">
        {item ? <HqCardToChatButton item={item} /> : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(skipAll)}
        >
          {targets.length > 1
            ? translate('auto.hqWaitingReply.skipAll', 'Skip all')
            : translate('auto.hqWaitingReply.skip', 'Skip')}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            onLater()
          }}
        >
          {translate('auto.hqWaitingReply.later', 'Later')}
        </Button>
        <Button type="button" size="xs" disabled={busy} onClick={send}>
          {translate('auto.hqWaitingReply.send', 'Send to chat')}
        </Button>
      </div>
    </div>
  )
}

/** One answer can wait in several chats; they share a card. Each chat still gets the words said
 *  since its own question. */
export function groupHqWaitingReplies(items: readonly PulseInboxItem[]): Map<string, Target[]> {
  const groups = new Map<string, Target[]>()
  for (const item of items) {
    const ref = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
    if (!ref || isIncomingReview(item)) {
      continue
    }
    const answer = `${ref.author}:${ref.replyTs}`
    groups.set(answer, [...(groups.get(answer) ?? []), { itemId: item.id, ref }])
  }
  // Custom build (hq-reply-in-place): a card is named by the questions it answers, not by the newest
  // message, so the person's next message redraws it instead of popping a new one.
  const byQuestions = new Map<string, Target[]>()
  for (const targets of groups.values()) {
    const ids = targets.map((target) => target.ref.waitingId).sort()
    byQuestions.set(`${targets[0]?.ref.author ?? ''}:${ids.join(',')}`, targets)
  }
  // Why newest question first: its words since that question are the card's quote.
  for (const targets of byQuestions.values()) {
    targets.sort((a, b) => b.ref.askedAt - a.ref.askedAt)
  }
  return byQuestions
}

let watched: HqWaitingReplyToastMemory | null = null

/** Pops each new answer, redraws a card whose chats changed, and closes the ones handled. */
export function syncHqWaitingReplyToasts(
  items: readonly PulseInboxItem[],
  memory: HqWaitingReplyToastMemory
): void {
  memory.items = items
  if (!watched) {
    onHqCardSettling(() => watched && syncHqWaitingReplyToasts(watched.items, watched))
  }
  watched = memory
  const groups = groupHqWaitingReplies(
    items.filter((item) => !isHqCardSettling(hqInboxCardId(item.id)))
  )
  for (const [answer, drawn] of memory.shown) {
    if (!groups.has(answer)) {
      // Why: regrouped, not handled — its open question is due again once the group is back.
      if (items.some((item) => drawn.split(',').some((part) => part.startsWith(`${item.id}@`)))) {
        memory.seen.delete(answer)
      }
      popups.dismiss(answer)
      memory.shown.delete(answer)
    }
  }
  for (const [answer, targets] of groups) {
    const drawn = targets.map((target) => `${target.itemId}@${target.ref.replyTs}`).join(',')
    const shown = memory.shown.get(answer)
    if (
      shown === drawn ||
      memory.later.has(answer) ||
      (shown === undefined && memory.seen.has(answer))
    ) {
      continue
    }
    if (shown === undefined && memory.shown.size >= MAX_SHOWN) {
      continue
    }
    memory.seen.add(answer)
    memory.shown.set(answer, drawn)
    const onLater = (): void => {
      memory.later.add(answer)
      memory.shown.delete(answer)
      popups.dismiss(answer)
      syncHqWaitingReplyToasts(memory.items, memory)
    }
    const onRefused = (): void => {
      memory.seen.delete(answer)
      syncHqWaitingReplyToasts(memory.items, memory)
    }
    const id = popups.id(answer)
    showMeasuredCustomToast(
      () => (
        <HqWaitingReplyToast
          targets={targets}
          item={items.find((row) => row.id === targets[0]?.itemId) ?? null}
          onLater={onLater}
          onRefused={onRefused}
        />
      ),
      {
        id,
        duration: Number.POSITIVE_INFINITY,
        unstyled: true,
        dismissible: false,
        closeButton: false,
        onDismiss: () => {
          // Why: an old popup's farewell must not forget the one that came back.
          if (popups.id(answer) === id) {
            memory.shown.delete(answer)
          }
        }
      }
    )
  }
}
