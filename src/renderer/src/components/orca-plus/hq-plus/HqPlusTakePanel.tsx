// Custom build (hq-plus-ui-v5): «To work» on a Slack, ClickUp or mail request opens here on the right —
// the suggested project preselected, any project and any of its chats (or a new one) to choose, the
// request's text to adjust and a note. A new chat for a scout request goes the classic «Do» way
// (ClickUp task, then Claude in the project); an existing chat gets the request as its next turn.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  HQ_INTAKE_KIND,
  hqIntakePrompt,
  hqRequestTakePrompt,
  readHqIntake
} from '../../../../../shared/hq-slack-intake'
import { readHqSlackRequestRef } from '../../../../../shared/hq-slack-request-bell'
import type { HqSlackScoutDraft } from '../../../../../shared/hq-slack-scout'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { HqRouteForm } from '../pulse-bell/HqRouteForm'
import { hqRouteTargetFor } from '../pulse-bell/hq-intake-toasts'
import { useHqRouteLeads } from '../pulse-bell/use-hq-route-leads'
import { hqSentNote } from '../pulse-bell/hq-route-delivery'
import { sendHqRoutePromptTo, type HqRouteTarget } from '../pulse-bell/hq-route-send'
import { replyPrompt, sendHqWaitingReplyTo } from '../pulse-bell/hq-waiting-reply-reservation'
import {
  HQ_ROUTE_NEW_CHAT,
  hqProjectChats,
  hqRepoOfWorktree,
  hqRouteChatValue
} from '../pulse-bell/hq-route-targets'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { hqPlusSaid } from '../../../../../shared/hq-plus-said'
import { heldHqDrafts, hqInboxCardId, isHqCardInFlight, settleHqCard } from './hq-card-settling'
import type { HqPlusResult } from './hq-plus-actions'
import { doHqSlackRequest } from '../slack-requests/hq-slack-request-actions'
import { hqPlusTakeChatChoice, hqPlusTakeHint, hqPlusTakeHintRepo } from './hq-plus-take-hint'
import { hqPlusWorktreeOfSession } from './hq-plus-router'
import { hqPlusLiveChatOf } from './hq-plus-live-chat'
import { hqPlusTakeKey, recordHqPlusTake } from './hq-plus-take-record'
import { HqPlusTakeGuess } from './HqPlusTakeGuess'

type Request = {
  title: string
  author: string
  text: string
  repoId: string | null
  draft: HqSlackScoutDraft | null
  /** Custom build (hq-plus-cards): a person's answer, sent to the chat and project the owner picks. */
  reply?: HqWaitingReplyRef
  /** The chat picked at first: the one that asked, for an answer. */
  chat?: string
  /** Custom build (hq-intake-thread): a Slack thread read whole — `text` holds it; its links go along. */
  thread?: { links: string[] }
}

/** Custom build (hq-plus-instant): the panel closes on the click; what he chose and typed waits here
 *  for a send that is refused. `refId`: the request it was typed for. */
type TakeDraft = {
  refId: string | null
  repoId: string | null
  chat: string
  text: string
  note: string
  kind: string
  why: string
}
const takeDrafts = heldHqDrafts<TakeDraft>()

async function loadRequest(item: PulseInboxItem): Promise<Request | null> {
  if (isIncomingReview(item)) {
    return null
  }
  if (item.kind === HQ_WAITING_REPLY_KIND) {
    const reply = readHqWaitingReplyRef(item.refId)
    return reply
      ? {
          title: reply.question || item.title,
          author: reply.author,
          text: hqPlusSaid(reply.reply, reply.author).text,
          repoId: hqRepoOfWorktree(useAppStore.getState(), reply.worktreeId),
          draft: null,
          reply,
          chat: reply.sessionId ? hqRouteChatValue(reply.sessionId) : undefined
        }
      : null
  }
  if (item.kind === HQ_INTAKE_KIND) {
    const intake = readHqIntake(item.refId)
    if (!intake) {
      return null
    }
    // Custom build (hq-intake-thread, owner 03.11): the chat gets the thread whole and its links, not
    // the person's last lines; Slack unread, the card's own text goes as before.
    const whole =
      !intake.conversationId && intake.threadTs
        ? await window.api.pulseBell.intakeThread(intake.channel, intake.threadTs).catch(() => null)
        : null
    return {
      title: item.title,
      author: intake.author,
      text: whole?.lines.length ? whole.lines.join('\n') : intake.text,
      repoId: intake.repoId,
      draft: null,
      ...(whole?.lines.length ? { thread: { links: whole.links } } : {})
    }
  }
  const ref = readHqSlackRequestRef(item.refId)
  if (!ref) {
    return null
  }
  const [drafts, pages] = await Promise.all([
    window.api.hqProjects.slackDrafts(),
    window.api.hqProjects.list()
  ])
  const draft = drafts.ok ? (drafts.drafts.find((entry) => entry.id === ref.id) ?? null) : null
  if (!draft) {
    return null
  }
  const page = pages.ok ? pages.pages.find((entry) => entry.slug === draft.project) : undefined
  return {
    title: item.title,
    author: draft.author,
    text: draft.description || draft.quote || draft.title,
    repoId: page?.repoId ?? null,
    draft
  }
}

function repoName(repoId: string | null): string | null {
  return useAppStore.getState().repos.find((repo) => repo.id === repoId)?.displayName ?? null
}

/** The HQ page slug of a project, so a new chat for a scout request can go the classic way. */
async function slugOfRepo(repoId: string): Promise<string | null> {
  const pages = await window.api.hqProjects.list()
  return pages.ok ? (pages.pages.find((page) => page.repoId === repoId)?.slug ?? null) : null
}

export function HqPlusTakePanel({
  item,
  onSent,
  onChanged,
  onCancel
}: {
  item: PulseInboxItem
  /** The click: the send is on its way, to this chat when it goes to one that already exists. */
  onSent: (sessionId: string | null) => void
  /** The send is over, taken or refused. */
  onChanged: () => void
  onCancel: () => void
}): React.JSX.Element {
  const [request, setRequest] = useState<Request | null | 'loading'>('loading')
  const [repoId, setRepoId] = useState<string | null>(null)
  const [chat, setChat] = useState<string>(HQ_ROUTE_NEW_CHAT)
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const leads = useHqRouteLeads(repoId)
  // Custom build (hq-attribution-log): what the panel opened on, judged against what is sent.
  const proposed = useRef<{ repoId: string | null; chat: string; kind: string | null }>({
    repoId: null,
    chat: HQ_ROUTE_NEW_CHAT,
    kind: null
  })
  // Custom build (hq-intake-decide, owner 03.11): the card's kind HQ proposed, and why he changed things.
  const [kind, setKind] = useState('do')
  const [why, setWhy] = useState('')
  const guess = hqPlusTakeHint(item.id)?.guess ?? null
  useEffect(() => {
    let live = true
    setRequest('loading')
    // Custom build (hq-plus-take-hint, owner 02.11): the project and chat the card showed come
    // preselected; the owner checks them and sends.
    const hint = hqPlusTakeHint(item.id)
    void Promise.all([
      loadRequest(item).catch(() => null),
      hint?.project ? window.api.hqProjects.list().catch(() => null) : Promise.resolve(null),
      // Custom build (A8): the chat already carrying this work, from the router's registry.
      hqPlusLiveChatOf(hint)
    ]).then(([loaded, pages, liveChat]) => {
      if (!live) {
        return
      }
      const hinted = hqPlusTakeHintRepo(
        hint?.project ?? null,
        pages?.ok ? pages.pages : [],
        useAppStore.getState().repos
      )
      // Why the live chat's own project last (A8): a card that names no project still opens the chat
      // already carrying its work.
      const liveWorktree = liveChat
        ? hqPlusWorktreeOfSession(useAppStore.getState().unifiedTabsByWorktree, liveChat)
        : null
      const repo =
        hinted ??
        loaded?.repoId ??
        (liveWorktree ? hqRepoOfWorktree(useAppStore.getState(), liveWorktree) : null)
      // Why only an open chat of that project: a closed one, or another project's, cannot take it.
      const choice = hqPlusTakeChatChoice({
        loaded: loaded?.chat,
        hinted: hint?.sessionId ?? null,
        live: liveChat,
        openSessionIds: hqProjectChats(useAppStore.getState(), repo).map((entry) => entry.sessionId)
      })
      const chatValue =
        loaded?.chat ?? (choice.sessionId ? hqRouteChatValue(choice.sessionId) : HQ_ROUTE_NEW_CHAT)
      const proposedKind = hint?.guess?.kind ?? null
      proposed.current = { repoId: repo, chat: chatValue, kind: proposedKind }
      setKind(proposedKind ?? (loaded?.reply ? 'reply' : 'do'))
      setRequest(loaded)
      const kept = takeDrafts.read(item.id)
      setWhy(kept?.why ?? '')
      setRepoId(kept ? kept.repoId : repo)
      setChat(kept?.chat ?? chatValue)
      // Why only for the same words: a request that changed since is read anew.
      setText(kept && kept.refId === item.refId ? kept.text : (loaded?.text ?? ''))
      setNote(kept?.note ?? '')
      if (kept) {
        setKind(kept.kind)
      }
    })
    return () => {
      live = false
    }
  }, [item])

  if (request === 'loading') {
    return (
      <p className="hqp-empty">{translate('auto.hqPlus.take.loading', 'Reading the request…')}</p>
    )
  }
  if (!request || isIncomingReview(item)) {
    return (
      <div className="hqp-take">
        <p className="hqp-empty">
          {isIncomingReview(item)
            ? translate('auto.hqIncoming.open', 'Review in Board → Approve')
            : translate('auto.hqPlus.take.gone', 'This request is already decided.')}
        </p>
        <div className="hqp-row-f">
          <span className="hqp-spacer" />
          <button type="button" className="hqp-pill" onClick={onCancel}>
            {translate('auto.hqPlus.take.back', 'Back')}
          </button>
        </div>
      </div>
    )
  }

  const cardId = hqInboxCardId(item.id)
  const send = (): void => {
    if (!repoId || isHqCardInFlight(cardId)) {
      return
    }
    const sentRepo = repoId
    const sentChat = chat
    const sentKind = kind
    const sentWhy = why
    const recordTake = (): void =>
      void Promise.all([
        slugOfRepo(proposed.current.repoId ?? '').catch(() => null),
        slugOfRepo(sentRepo).catch(() => null)
      ]).then(([proposedSlug, sentSlug]) =>
        recordHqPlusTake({
          key: hqPlusTakeKey(item, hqPlusTakeHint(item.id)?.key ?? null),
          proposedProject: proposed.current.repoId
            ? (proposedSlug ?? repoName(proposed.current.repoId))
            : null,
          proposedChat: proposed.current.chat,
          project: sentSlug ?? repoName(sentRepo),
          chat: sentChat,
          // Why only with HQ's own kind: a kind nobody proposed is no guess to judge.
          proposedKind: proposed.current.kind,
          kind: proposed.current.kind ? sentKind : null,
          why: sentWhy
        })
      )
    const projectName = repoName(repoId)
    const draft = request.draft
    const target = hqRouteTargetFor(
      repoId,
      chat,
      (draft?.title ?? request.title).slice(0, 60),
      leads
    )
    const noTarget = (say?: (reason: string) => void): false => {
      const reason = translate('auto.hqIntake.noTarget', 'Pick a project and a chat first')
      toast.error(reason)
      say?.(reason)
      return false
    }
    const deliver = async (to: HqRouteTarget, say: (reason: string) => void): Promise<boolean> => {
      const where = to.kind === 'chat' ? `«${to.chat.title}»` : `a new chat «${to.name}»`
      const reply = request.reply
      if (reply) {
        // Why (Codex 04.12): one reservation with Pass, Reopen and New chat; the waiting stays his.
        const prompt = replyPrompt(reply, text, { projectName, note })
        if (!(await sendHqWaitingReplyTo(reply, to, prompt, say))) {
          return false
        }
        toast.success(translate('auto.hqPlus.take.sent', 'Sent to {{where}}', { where }))
        return true
      }
      const intake = draft ? null : readHqIntake(item.refId)
      const prompt = intake
        ? hqIntakePrompt(
            request.thread
              ? {
                  ...intake,
                  text,
                  wholeThread: true,
                  links: [...new Set([...intake.links, ...request.thread.links])]
                }
              : { ...intake, text },
            { projectName, note }
          )
        : hqRequestTakePrompt(
            {
              source: draft?.source === 'clickup' ? 'ClickUp' : 'Slack',
              author: request.author,
              link: draft?.permalink || null,
              text
            },
            { projectName, note }
          )
      const result = await sendHqRoutePromptTo(
        to,
        prompt,
        intake || (draft && window.api.pulseBell.incomingReview)
          ? { id: item.id, refId: item.refId, note, ...(!request.thread ? { text } : {}) }
          : undefined,
        undefined,
        say
      )
      if (!result.sent) {
        return false
      }
      if (intake) {
        const { closeIntake } = window.api.pulseBell
        await closeIntake(item.id, 'sent', hqSentNote(result, where), result.sessionId, item.refId)
      } else if (draft) {
        await window.api.hqProjects.takeSlackDraft({ id: draft.id })
      }
      if (!result.recovered) {
        toast.success(translate('auto.hqPlus.take.sent', 'Sent to {{where}}', { where }))
      }
      return true
    }
    // Custom build (hq-plus-instant): the panel goes on the click, the send runs behind it; a refusal
    // brings the card back with the reason, and its To work opens on the same words.
    const leave = (
      work: (say: (reason: string) => void) => Promise<boolean>,
      sessionId: string | null
    ): void => {
      takeDrafts.keep(item.id, { refId: item.refId, repoId, chat, text, note, kind, why })
      let reason = translate(
        'auto.hqPlus.take.notSent',
        'It was not sent — the card is back, and To work keeps your text.'
      )
      const write = async (): Promise<HqPlusResult> => {
        try {
          const sent = await work((said) => {
            reason = said
          }).catch((error: unknown) => {
            // Why here too: the panel is closed, so the toast is the only word away from the card.
            reason = String(error)
            toast.error(reason)
            return false
          })
          if (!sent) {
            return { ok: false, message: reason }
          }
          takeDrafts.drop(item.id)
          recordTake()
          return { ok: true }
        } finally {
          onChanged()
        }
      }
      if (settleHqCard(cardId, write)) {
        onSent(sessionId)
      }
    }
    // Why: the scout's take path drops the owner's note and a ClickUp task's edited text; with
    // either, the prompt path below carries both.
    const plainTake =
      !note.trim() && (draft?.source !== 'clickup' || text.trim() === request.text.trim())
    if (draft && chat === HQ_ROUTE_NEW_CHAT && plainTake) {
      leave(async (say) => {
        const slug = await slugOfRepo(sentRepo)
        if (slug) {
          return doHqSlackRequest({ ...draft, project: slug, description: text })
        }
        if (!target) {
          return noTarget(say)
        }
        return deliver(target, say)
      }, null)
      return
    }
    if (!target) {
      noTarget()
      return
    }
    leave((say) => deliver(target, say), target.kind === 'chat' ? target.chat.sessionId : null)
  }
  return (
    <form
      className="hqp-take"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <p className="hqp-agents-sum">
        {request.reply
          ? translate('auto.hqPlus.take.replyTitle', '{{author}}’s answer → chat', {
              author: request.author
            })
          : translate('auto.hqPlus.take.title', 'To work')}
      </p>
      <strong className="hqp-take-h">{request.title}</strong>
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
        pinned={{ label: translate('auto.hqRoute.leads', 'Leads of this work'), chats: leads }}
        disabled={false}
        portal={null}
      />
      {guess ? (
        <HqPlusTakeGuess
          guess={guess}
          kind={kind}
          onKindChange={setKind}
          changed={
            repoId !== proposed.current.repoId ||
            chat !== proposed.current.chat ||
            (proposed.current.kind !== null && kind !== proposed.current.kind)
          }
          why={why}
          onWhyChange={setWhy}
          disabled={false}
        />
      ) : null}
      <label className="hqp-take-l">
        <span>
          {request.reply
            ? translate('auto.hqPlus.take.answer', 'Answer')
            : translate('auto.hqPlus.take.request', 'Request')}
        </span>
        <Textarea value={text} rows={8} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="hqp-opts hqp-take-acts">
        <span className="hqp-spacer" />
        <button type="button" className="hqp-opt" data-ghost="true" onClick={onCancel}>
          {translate('auto.hqPlus.take.cancel', 'Cancel')}
        </button>
        <button
          type="submit"
          className="hqp-opt"
          data-main="true"
          disabled={!repoId || !text.trim()}
        >
          {chat === HQ_ROUTE_NEW_CHAT
            ? translate('auto.hqPlus.take.startNew', 'Start a new chat')
            : translate('auto.hqPlus.take.sendChat', 'Send to the chat')}
        </button>
      </div>
    </form>
  )
}
