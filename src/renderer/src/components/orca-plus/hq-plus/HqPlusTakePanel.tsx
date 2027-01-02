// Custom build (hq-plus-ui-v5): «To work» on a Slack, ClickUp or mail request opens here on the right —
// the suggested project preselected, any project and any of its chats (or a new one) to choose, the
// request's text to adjust and a note. A new chat for a scout request goes the classic «Do» way
// (ClickUp task, then Claude in the project); an existing chat gets the request as its next turn.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import { sameHqIntakeContent } from '../../../../../shared/hq-intake-content'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  hqIntakePrompt,
  hqRequestTakePrompt,
  readHqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { HqRouteForm } from '../pulse-bell/HqRouteForm'
import { hqRouteTargetFor } from '../pulse-bell/hq-intake-toasts'
import { useHqRouteLeads } from '../pulse-bell/use-hq-route-leads'
import { hqSentNote, NOT_SENT, type Sent } from '../pulse-bell/hq-route-delivery'
import { sendHqRoutePromptTo, type HqRouteTarget } from '../pulse-bell/hq-route-send'
import { replyPrompt, sendHqWaitingReplyTo } from '../pulse-bell/hq-waiting-reply-reservation'
import {
  HQ_ROUTE_NEW_CHAT,
  hqProjectChats,
  hqRepoOfWorktree,
  hqRouteChatValue
} from '../pulse-bell/hq-route-targets'
import { hqInboxCardId, refuseSecondHqAnswer, settleHqCard } from './hq-card-settling'
import type { HqPlusResult } from './hq-plus-actions'
import { doHqSlackRequest } from '../slack-requests/hq-slack-request-actions'
import { hqPlusTakeChatChoice, hqPlusTakeHint, hqPlusTakeHintRepo } from './hq-plus-take-hint'
import { hqPlusWorktreeOfSession } from './hq-plus-router'
import { hqPlusLiveChatOf } from './hq-plus-live-chat'
import { hqPlusTakeKey, recordHqPlusTake } from './hq-plus-take-record'
import {
  loadHqPlusTakeRequest,
  repoName,
  slugOfRepo,
  takeDrafts,
  type HqPlusTakeRequest
} from './hq-plus-take-request'
import { HqPlusTakeGuess } from './HqPlusTakeGuess'

export function HqPlusTakePanel({
  item,
  onSent,
  onChanged,
  expired = false,
  onCancel
}: {
  item: PulseInboxItem
  expired?: boolean
  /** The click: the send is on its way, to this chat when it goes to one that already exists. What it
   *  returns is called with the chat that took the request, once that chat has it. */
  onSent: (sessionId: string | null) => ((takenBy: string | null) => void) | undefined
  /** The send is over, taken or refused. */
  onChanged: () => void
  onCancel: () => void
}): React.JSX.Element {
  const [request, setRequest] = useState<HqPlusTakeRequest | null | 'loading'>('loading')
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
  const loadedItem = useRef<PulseInboxItem | null>(null)
  const loadedText = useRef('')
  useEffect(() => {
    // Why: until this item's request is read, the fields still hold the previous one's.
    if (loadedItem.current === item) {
      takeDrafts.follow(item.id, {
        refId: item.refId,
        repoId,
        chat,
        text,
        read: loadedText.current,
        note,
        kind,
        why
      })
    }
  }, [item, repoId, chat, text, note, kind, why])
  useEffect(() => {
    let live = true
    setRequest('loading')
    // Custom build (hq-plus-take-hint, owner 02.11): the project and chat the card showed come
    // preselected; the owner checks them and sends.
    const hint = hqPlusTakeHint(item.id)
    void Promise.all([
      loadHqPlusTakeRequest(item).catch(() => null),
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
      loadedItem.current = item
      loadedText.current = loaded?.text ?? ''
      const kept = takeDrafts.read(item.id)
      setWhy(kept?.why ?? '')
      setRepoId(kept ? kept.repoId : repo)
      setChat(kept?.chat ?? chatValue)
      // Why only his own words, for the same request: a message changed in Slack since is read anew.
      setText(
        kept && kept.text !== kept.read && sameHqIntakeContent(item.refId, kept.refId)
          ? kept.text
          : (loaded?.text ?? '')
      )
      setNote(kept?.note ?? '')
      if (kept) {
        setKind(kept.kind)
      }
    })
    return () => {
      live = false
    }
  }, [item])

  if (expired) {
    return (
      <div className="space-y-3">
        <p role="status">Карточка больше недоступна. Скопируйте свои правки перед выходом.</p>
        {request && request !== 'loading' && text !== request.text && (
          <Textarea aria-label="Изменённый текст" readOnly value={text} />
        )}
        {note && <Textarea aria-label="Заметка" readOnly value={note} />}
        {why && <Textarea aria-label="Причина" readOnly value={why} />}
        <button type="button" className="hqp-opt" onClick={onCancel}>
          Закрыть
        </button>
      </div>
    )
  }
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
            ? translate('auto.hqIncoming.open', 'Review in Feed → Approve')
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
    if (!repoId || refuseSecondHqAnswer(cardId)) {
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
    const noTarget = (say?: (reason: string) => void): Sent => {
      const reason = translate('auto.hqIntake.noTarget', 'Pick a project and a chat first')
      toast.error(reason)
      say?.(reason)
      return NOT_SENT
    }
    const deliver = async (to: HqRouteTarget, say: (reason: string) => void): Promise<Sent> => {
      const where = to.kind === 'chat' ? `«${to.chat.title}»` : `a new chat «${to.name}»`
      const reply = request.reply
      if (reply) {
        // Why (Codex 04.12): one reservation with Pass, Reopen and New chat; the waiting stays his.
        const prompt = replyPrompt(reply, text, { projectName, note })
        const passed = await sendHqWaitingReplyTo(reply, to, prompt, say)
        if (passed.sent && !passed.recovered) {
          toast.success(translate('auto.hqPlus.take.sent', 'Sent to {{where}}', { where }))
        }
        return passed
      }
      const intake = draft ? null : readHqIntake(item.refId)
      const prompt = intake
        ? hqIntakePrompt({ ...(request.thread ?? intake), text }, { projectName, note })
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
          ? { id: item.id, refId: item.refId, note, text }
          : undefined,
        undefined,
        say
      )
      if (!result.sent) {
        return result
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
      return result
    }
    // Custom build (hq-plus-instant): the panel goes on the click, the send runs behind it; a refusal
    // brings the card back with the reason, and its To work opens on the same words.
    const leave = (
      work: (say: (reason: string) => void) => Promise<Sent>,
      sessionId: string | null
    ): void => {
      takeDrafts.keep(item.id, {
        refId: item.refId,
        repoId,
        chat,
        text,
        read: loadedText.current,
        note,
        kind,
        why
      })
      let reason = translate(
        'auto.hqPlus.take.notSent',
        'It was not sent — the card is back, and To work keeps your text.'
      )
      let landed: ReturnType<typeof onSent>
      const write = async (): Promise<HqPlusResult> => {
        try {
          const { sent, sessionId: takenBy } = await work((said) => {
            reason = said
          }).catch((error: unknown) => {
            // Why here too: the panel is closed, so the toast is the only word away from the card.
            reason = String(error)
            toast.error(reason)
            return NOT_SENT
          })
          if (!sent) {
            return { ok: false, message: reason }
          }
          takeDrafts.drop(item.id)
          recordTake()
          landed?.(takenBy)
          return { ok: true }
        } finally {
          onChanged()
        }
      }
      if (settleHqCard(cardId, write)) {
        landed = onSent(sessionId)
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
          return {
            sent: await doHqSlackRequest({ ...draft, project: slug, description: text }),
            sessionId: null
          }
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
