// Custom build (hq-slack-intake): a 👾-marked Slack message pops bottom-right as «To work» — who said
// it and where, what it is in a line, the suggested project — and the owner sends it to a chat of
// any project with a note, keeps it in Notes for later, or skips it.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { hqIntakeShownWhole, sameHqIntakeContent } from '../../../../../shared/hq-intake-content'
import { hqCaseAskedAt } from '../../../../../shared/hq-one-case-news'
import { useEffect, useState } from 'react'
import { ExternalLink, Inbox } from 'lucide-react'
import { toast } from 'sonner'
import {
  HQ_INTAKE_KIND,
  HQ_ROUTER_KEY_PREFIX,
  hqIntakePrompt,
  hqIntakeVenueLabel,
  readHqIntake,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { useAppStore } from '@/store'
import { HqCardToChatButton } from '../hq-plus/HqCardToChatButton'
import {
  hqInboxCardId,
  dropDoubleClick,
  heldHqDrafts,
  isHqCardSettling,
  onHqCardSettling,
  refuseSecondHqAnswer,
  settleHqCard,
  useHqCardSettleError
} from '../hq-plus/hq-card-settling'
import { HqPlusCardParts } from '../hq-plus/HqPlusCardParts'
import { sendHqPlusCardToProjects } from '../hq-plus/hq-plus-card-parts'
import { useHqPlusCardParts } from '../hq-plus/use-hq-plus-card-parts'
import { HqPlusProjectSend } from '../hq-plus/HqPlusProjectSend'
import { sendHqPlusCardToProject, type HqPlusProjectPick } from '../hq-plus/hq-plus-project-send'
import { useHqPlusProjectOffers } from '../hq-plus/use-hq-plus-project-offers'
import { useScrollToAsked } from './use-scroll-to-asked'
import { HqRouteForm } from './HqRouteForm'
import { hqSentNote } from './hq-route-delivery'
import { sendHqRoutePromptTo, type HqRouteTarget } from './hq-route-send'
import {
  HQ_ROUTE_NEW_CHAT,
  hqProjectChats,
  hqProjectNewChatWorktree,
  hqRouteChatValue,
  type HqRouteChat
} from './hq-route-targets'
import { comebackToastIds, showMeasuredCustomToast } from '../measured-custom-toast'

// Why: a burst (marks made on the phone while the Mac slept) must not wall the screen.
const MAX_SHOWN = 3

const popups = comebackToastIds('intake-toast')

/** Custom build (hq-plus-instant): the owner's picks, kept until the send is taken. */
type IntakeDraft = { repoId: string | null; chat: string; note: string }
const intakeDrafts = heldHqDrafts<IntakeDraft>()

/** `seen` keeps the time each card popped with: a new request in it moves that time. */
type Memory = { seen: Map<string, number>; shown: Set<string> }
const memory: Memory = { seen: new Map(), shown: new Set() }

/** The chosen chat as something to send to; null when the project has no workspace for a new one. */
export function hqRouteTargetFor(
  repoId: string | null,
  chat: string,
  newChatName: string,
  leads: readonly HqRouteChat[] = []
): HqRouteTarget | null {
  const state = useAppStore.getState()
  if (chat === HQ_ROUTE_NEW_CHAT) {
    const worktreeId = hqProjectNewChatWorktree(state, repoId)
    return worktreeId ? { kind: 'new', worktreeId, name: newChatName } : null
  }
  const sessionId = chat.replace(/^chat:/, '')
  const entry = [...leads, ...hqProjectChats(state, repoId)].find(
    (candidate) => candidate.sessionId === sessionId
  )
  return entry ? { kind: 'chat', chat: entry } : null
}

function repoName(repoId: string | null): string | null {
  return useAppStore.getState().repos.find((repo) => repo.id === repoId)?.displayName ?? null
}

function HqIntakeCard({
  item,
  intake
}: {
  item: PulseInboxItem
  intake: HqIntake
}): React.JSX.Element {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null)
  // Custom build (hq-router): the router's pick is the card's default; «Send» is the owner's yes.
  const route = intake.route ?? null
  const routed = route && route.target !== HQ_ROUTE_NEW_CHAT ? route : null
  const cardId = hqInboxCardId(item.id)
  const offers = useHqPlusProjectOffers(item, intake)
  const cardParts = useHqPlusCardParts(item, intake)
  const toProject = offers.projects.length > 0
  const [kept] = useState(() => intakeDrafts.read(item.id))
  const failure = useHqCardSettleError([cardId])
  const [repoId, setRepoId] = useState(kept ? kept.repoId : (routed?.repoId ?? intake.repoId))
  const [chat, setChat] = useState<string>(
    kept?.chat ?? (routed ? hqRouteChatValue(routed.target) : HQ_ROUTE_NEW_CHAT)
  )
  const [note, setNote] = useState(kept?.note ?? '')
  useEffect(
    () => intakeDrafts.follow(item.id, { repoId, chat, note }),
    [item.id, repoId, chat, note]
  )
  // Why a state: the card is drawn when it pops or a new request lifts it, so its age is read then.
  const [shownAt] = useState(() => Date.now())
  const saidAt = hqCaseAskedAt(intake) ?? intake.at
  const textRef = useScrollToAsked(item.refId)
  const close = (): void => {
    if (memory.shown.delete(item.id)) {
      popups.dismiss(item.id)
    }
  }
  // Custom build (hq-plus-instant): the popup goes on the click; a refusal pops it again with the
  // reason and the owner's picks, unless the request was handled meanwhile.
  const run = (work: (say: (reason: string) => void) => Promise<boolean>): void => {
    if (refuseSecondHqAnswer(cardId)) {
      return
    }
    intakeDrafts.keep(item.id, { repoId, chat, note })
    let reason = translate(
      'auto.hqIntake.retry',
      'Could not finish this action. Check the request and retry.'
    )
    const comeBack = async (): Promise<void> => {
      const items = await window.api.pulseBell.list().catch(() => null)
      const updated = items?.find((row) => row.id === item.id && row.doneAt === null)
      // Why: a late answer may have taken the card off again while the list was read.
      if ((items && !updated) || isHqCardSettling(cardId)) {
        return
      }
      showHqIntakeCard(updated ?? item)
      if (updated && !sameHqIntakeContent(updated.refId, item.refId)) {
        toast.error(
          translate(
            'auto.hqIntake.changed',
            'The request changed. Review the new message before continuing.'
          )
        )
      }
    }
    const started = settleHqCard(
      cardId,
      async () => {
        const done = await work((said) => {
          reason = said
        }).catch((error: unknown) => {
          console.warn('[intake] action failed:', error)
          toast.error(reason)
          return false
        })
        if (done) {
          intakeDrafts.drop(item.id)
          close()
        }
        return done ? { ok: true } : { ok: false, message: reason }
      },
      { onFailed: () => void comeBack(), onOverdue: () => void comeBack() }
    )
    if (started) {
      close()
    }
  }
  const send = (): void => {
    const target = hqRouteTargetFor(repoId, chat, intake.summary.slice(0, 60) || intake.author)
    if (!target) {
      toast.error(translate('auto.hqIntake.noTarget', 'Pick a project and a chat first'))
      return
    }
    run((say) => sendTo(target, say))
  }
  const sendTo = async (target: HqRouteTarget, say: (reason: string) => void): Promise<boolean> => {
    const result = await sendHqRoutePromptTo(
      target,
      hqIntakePrompt(intake, { projectName: repoName(repoId), note }),
      { id: item.id, refId: item.refId, note },
      undefined,
      say
    )
    if (result.sent) {
      await window.api.pulseBell.closeIntake(
        item.id,
        'sent',
        hqSentNote(
          result,
          target.kind === 'chat' ? `«${target.chat.title}»` : `a new chat «${target.name}»`
        ),
        result.sessionId,
        item.refId
      )
    }
    return result.sent
  }
  const sendToProjects = (projects: HqPlusProjectPick[], lead?: string): void =>
    run(async (say) => {
      const chosen = { id: item.id, refId: item.refId, note, lead }
      const sent = await sendHqPlusCardToProjects(projects, chosen)
      if (!sent.ok) {
        say(sent.message)
      }
      return sent.ok
    })
  const later = async (say: (reason: string) => void): Promise<boolean> => {
    const noted = await window.api.pulseBell.keepIntakeInNotes(
      item.id,
      repoId === intake.repoId ? intake.project : repoName(repoId),
      note,
      item.refId
    )
    if (!noted.ok) {
      toast.error(noted.error)
      say(noted.error)
      return false
    }
    toast.success(translate('auto.hqIntake.kept', 'Kept in Notes — take it into work from there'))
    return true
  }
  const skip = async (): Promise<boolean> => {
    await window.api.pulseBell.closeIntake(item.id, 'skipped', 'Skipped', null, item.refId)
    return true
  }
  return (
    <div
      ref={setPortal}
      role="alertdialog"
      onClickCapture={dropDoubleClick}
      aria-label={translate('auto.hqIntake.title', 'To work: {{name}}', { name: intake.author })}
      className="flex w-[var(--width)] max-w-[calc(100vw-32px)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xs"
    >
      <div className="flex items-start gap-2">
        <Inbox className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {translate('auto.hqIntake.title', 'To work: {{name}}', { name: intake.author })}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[
              hqIntakeVenueLabel(intake),
              saidAt ? formatShortTimeAgo(saidAt, Math.max(shownAt, item.createdAt)) : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {intake.permalink ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={translate('auto.hqIntake.openSlack', 'Open in Slack')}
            aria-label={translate('auto.hqIntake.openSlack', 'Open in Slack')}
            onClick={() => void window.api.shell.openUrl(intake.permalink ?? '')}
          >
            <ExternalLink />
          </Button>
        ) : null}
      </div>
      {intake.summary ? <p className="text-xs font-medium">{intake.summary}</p> : null}
      <p
        ref={textRef}
        className={cn(
          'text-xs whitespace-pre-line text-muted-foreground',
          // Why: Skip closes every request of a folded card, so none may be cut off.
          hqIntakeShownWhole(item) ? 'max-h-[40vh] overflow-y-auto' : 'line-clamp-4'
        )}
      >
        {intake.text}
      </p>
      {intake.links.length + intake.files.length > 0 ? (
        <p className="truncate text-[11px] text-muted-foreground">
          {[...intake.links, ...intake.files].join(' · ')}
        </p>
      ) : null}
      {route ? (
        <div className="flex flex-col gap-1 rounded-md border border-border/60 px-2 py-1.5">
          <p className="text-xs">
            <span className="font-medium">
              {routed
                ? translate('auto.hqRouter.to', 'Router: «{{chat}}»', {
                    chat: routed.targetTitle ?? routed.target
                  })
                : translate('auto.hqRouter.new', 'Router: a new chat')}
            </span>
            <span className="text-muted-foreground"> — {route.why}</span>
          </p>
          {route.alternatives.length > 0 && !toProject ? (
            <div className="flex flex-wrap gap-1">
              {route.alternatives.map((other) => (
                <Button
                  key={other.sessionId}
                  type="button"
                  size="xs"
                  variant="outline"
                  title={translate('auto.hqRouter.other', 'Pick this chat instead')}
                  onClick={() => {
                    setRepoId(other.repoId)
                    setChat(hqRouteChatValue(other.sessionId))
                  }}
                >
                  {other.title.slice(0, 40)}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <HqPlusCardParts
        state={cardParts}
        popup
        onSend={(project, lead) => sendToProjects([project], lead)}
      />
      <HqPlusProjectSend
        onProjects={sendToProjects}
        item={item}
        offers={offers}
        popup={{ portal }}
        onProject={(project, lead) =>
          run(async (say) => {
            const chosen = { id: item.id, refId: item.refId, note, lead }
            const sent = await sendHqPlusCardToProject(project, chosen)
            if (!sent.ok) {
              say(sent.message)
            }
            return sent.ok
          })
        }
      />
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
        disabled={false}
        portal={portal}
      />
      {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
      <div className="flex flex-wrap justify-end gap-1">
        <HqCardToChatButton item={item} />
        <Button type="button" size="xs" variant="ghost" onClick={() => run(skip)}>
          {translate('auto.hqIntake.skip', 'Skip')}
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={() => run(later)}>
          {translate('auto.hqIntake.later', 'Later → Notes')}
        </Button>
        <Button
          type="button"
          size="xs"
          variant={toProject ? 'outline' : 'default'}
          disabled={!repoId}
          onClick={send}
        >
          {translate('auto.hqIntake.send', 'Send to chat')}
        </Button>
      </div>
    </div>
  )
}

/** Pops the card for this bell item, also when it was put off before (bell, Notes). */
export function showHqIntakeCard(item: PulseInboxItem): boolean {
  if (isIncomingReview(item)) {
    return false
  }
  const intake = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  if (!intake) {
    return false
  }
  memory.seen.set(item.id, item.createdAt)
  memory.shown.add(item.id)
  showMeasuredCustomToast(() => <HqIntakeCard item={item} intake={intake} />, {
    id: popups.id(item.id),
    duration: Number.POSITIVE_INFINITY,
    unstyled: true,
    dismissible: false,
    closeButton: false
  })
  return true
}

let last: readonly PulseInboxItem[] | null = null

/** Pops each new mark once and closes the cards of the ones handled (here, on the phone, or unmarked). */
export function syncHqIntakeToasts(items: readonly PulseInboxItem[]): void {
  if (last === null) {
    // Why not on an empty list: popups off, one he opened himself stays up.
    onHqCardSettling(() => last?.length && syncHqIntakeToasts(last))
  }
  last = items
  const open = new Map(
    items
      // Custom build (hq-router T4): what he pasted into «👾 Router» is already on its screen.
      .filter(
        (item) =>
          item.kind === HQ_INTAKE_KIND &&
          !isIncomingReview(item) &&
          !item.dedupeKey?.startsWith(HQ_ROUTER_KEY_PREFIX)
      )
      .map((item) => [item.id, item])
  )
  for (const id of memory.shown) {
    if (!open.has(id)) {
      popups.dismiss(id)
      memory.shown.delete(id)
    }
  }
  for (const item of open.values()) {
    // Custom build (hq-plus-instant): sent from here, the feed or To work, it leaves on the click;
    // forgotten as seen, so a refusal pops it again.
    if (isHqCardSettling(hqInboxCardId(item.id))) {
      if (memory.shown.delete(item.id)) {
        popups.dismiss(item.id)
        memory.seen.delete(item.id)
      }
      continue
    }
    if ((memory.seen.get(item.id) ?? -Infinity) >= item.createdAt) {
      continue
    }
    // Why: one put off with Later was read; it waits in Notes and the bell, not on screen. One on screen
    // is drawn anew all the same: the Router page marks a lifted card read at once.
    if (memory.shown.has(item.id) || (item.readAt === null && memory.shown.size < MAX_SHOWN)) {
      showHqIntakeCard(item)
    }
  }
}
