// Custom build (P5; P8, owner 26.12): «Chats | Progress» over the chat tree. Progress takes the feed's place
// on the left: the tree draws it, each project's goals beside its card.
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqProgress, HqProgressPoint, HqProgressTask } from '../../../../../shared/hq-progress'
import { buildHqProgress } from '../../../../../shared/hq-progress-build'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import { HqPlusModeSwitch } from '../../../../../shared/hq-plus-views/HqPlusTopBar'
import {
  HqPlusProgress,
  HqPlusProgressAccepted,
  HqPlusProgressStages,
  type HqProgressOwner
} from '../../../../../shared/hq-plus-views/HqPlusProgress'
import { hqProgressLines } from '../../../../../shared/hq-plus-views/hq-progress-colors'
import { headquartersTime } from '../../../../../shared/hq-plus-views/headquarters-copy'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqChatPicked } from '../hq/hq-chat-ask'
import { openRecordedChat } from '../hq/hq-open-chat-or-lead-live'
import type { HqPlusWorkBeside } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'
import { setHqPlusTreeMode, useHqPlusTreeMode, type HqPlusTreeMode } from './hq-plus-tree-mode'
import {
  hqProgressChats,
  hqProgressInRoom,
  hqProgressPagePath,
  hqProgressSuccessor
} from './hq-progress-chats'
import { hqProgressDoneWords, hqProgressWords } from './hq-progress-words'
import { useHqProgress } from './use-hq-progress'
import { useHqProgressDone } from './use-hq-progress-done'
import { useSharedSideScroll } from './use-shared-side-scroll'
import './hq-plus-progress-beside.css'

const NO_STEPS: HqChatLinksResult['continues'] = []

type Named = { sessionId: string; name: string }
type Opening = { state: 'opening' | 'opened' | 'failed'; chat: Named; next: Named | null }

export function HqPlusTreeSwitch({
  model,
  sessions,
  links,
  slugOf,
  shows,
  hqPath,
  now,
  approves,
  onShowApproves,
  openListed,
  onOpenReport,
  onOpenLink,
  children
}: {
  model: HqPlusWorkModel
  sessions: ReadonlyMap<string, HqLiveSession>
  links: HqChatLinksResult | null | undefined
  slugOf: (item: HqChatItem) => string | null
  /** Whether the room on view has this project. */
  shows: (ref: { repoId: string | null }) => boolean
  hqPath: string | null
  now: number
  /** Cards that wait in the feed's Approve, which Progress covers. */
  approves: number
  onShowApproves: () => void
  /** Shows a chat that is open now; false when it is not. */
  openListed: (sessionId: string) => boolean
  onOpenReport: (path: string) => void
  onOpenLink: (url: string) => void
  /** The chat tree, with Progress beside it or without. */
  children: (beside: HqPlusWorkBeside | null) => ReactNode
}): JSX.Element {
  const translate = useTranslate()
  const locale = useIntlLocale()
  const mode = useHqPlusTreeMode()
  const inProgress = mode === 'progress'
  const { facts, readAt, error, refresh } = useHqProgress(inProgress)
  const { busy, said, hush, done, giveBack } = useHqProgressDone(refresh)
  const [chatless, setChatless] = useState<string | null>(null)
  const continues = links?.continues ?? NO_STEPS
  const repos = useAppStoreKey('repos')
  const [opening, setOpening] = useState<Opening | null>(null)
  const press = useRef(0)
  const joinSideScroll = useSharedSideScroll()
  const bar = useRef<HTMLDivElement>(null)
  const scrolls = useRef<Record<HqPlusTreeMode, number>>({ chats: 0, progress: 0 })

  // The column itself scrolls, one for both views: each gets its own place back.
  useLayoutEffect(() => {
    if (bar.current?.parentElement) {
      bar.current.parentElement.scrollTop = scrolls.current[mode]
    }
  }, [mode])

  const progress = useMemo(
    () =>
      inProgress && facts
        ? buildHqProgress({
            works: facts.works,
            stages: facts.tasks,
            chats: hqProgressChats(model, sessions, continues, slugOf),
            ownChats: facts.chats,
            projects: repos,
            now
          })
        : null,
    [inProgress, facts, model, sessions, continues, slugOf, repos, now]
  )
  const words = hqProgressWords(translate)

  const pick = (next: HqPlusTreeMode): void => {
    if (next === mode) {
      return
    }
    scrolls.current[mode] = bar.current?.parentElement?.scrollTop ?? 0
    press.current += 1
    setOpening(null)
    setChatless(null)
    hush()
    setHqPlusTreeMode(next)
  }

  const openReport = (page: string): void => {
    // Why: a chat still on its way from History would cover the report.
    hqChatPicked()
    press.current += 1
    setOpening(null)
    setChatless(null)
    if (/^https?:\/\//i.test(page)) {
      onOpenLink(page)
      return
    }
    onOpenReport(hqProgressPagePath(page, hqPath))
  }

  const openChat = async (chat: Named): Promise<void> => {
    press.current += 1
    const mine = press.current
    setChatless(null)
    const nextId = hqProgressSuccessor(chat.sessionId, sessions, continues)
    const next = nextId
      ? { sessionId: nextId, name: sessions.get(nextId)?.name ?? words.noTitle }
      : null
    if (openListed(chat.sessionId)) {
      setOpening({ state: 'opened', chat, next })
      return
    }
    setOpening({ state: 'opening', chat, next })
    const outcome = await openRecordedChat(chat.sessionId)
    if (mine !== press.current) {
      return
    }
    setOpening(
      outcome === 'cancelled'
        ? null
        : { state: outcome === 'chat' ? 'opened' : 'failed', chat, next }
    )
  }

  const openPoint = (point: HqProgressPoint, task: HqProgressTask): void => {
    if (point.chat) {
      const { sessionId } = point.chat
      const name = sessions.get(sessionId)?.name ?? task.title ?? words.noTitle
      void openChat({ sessionId, name })
    } else if (point.page) {
      openReport(point.page)
    }
  }

  /** The report, else his own chat where it stands now, else the chat of the latest stage; without a chat it says so over the plan. */
  const openTask = (task: HqProgressTask): void => {
    const chat = task.points.findLast((point) => point.chat && point.stage !== 'ask')
    const point = chat ?? task.points.findLast((one) => one.chat ?? one.page)
    if (task.report) {
      openReport(task.report)
      return
    }
    if (task.chat) {
      const name = sessions.get(task.chat)?.name ?? task.title ?? words.noTitle
      void openChat({ sessionId: task.chat, name })
      return
    }
    if (point) {
      openPoint(point, task)
    }
    if (!point?.chat) {
      press.current += 1
      setOpening(null)
      setChatless(task.title ?? words.noTitle)
    }
  }
  const owner: HqProgressOwner = {
    words: hqProgressDoneWords(translate),
    busy,
    onOpenTask: openTask,
    onDone: (tasks) => void done(tasks),
    onReturn: (tasks) => void giveBack(tasks)
  }

  const reason =
    error?.kind === 'old-host'
      ? translate(
          'auto.hqProgress.oldHost',
          'this Orca+ does not send the plans yet, it needs an update'
        )
      : error?.reason
  const next = opening?.state === 'opening' ? null : opening?.next
  const shown = progress && hqProgressInRoom(progress, shows)
  const lines = hqProgressLines(shown?.projects.map(({ key }) => key) ?? [])
  const part = (some: Partial<HqProgress>): JSX.Element => (
    <HqPlusProgress
      bare
      progress={{ projects: [], accepted: [], chatsWithoutTask: 0, lastAt: null, ...some }}
      lines={lines}
      words={words}
      owner={owner}
      onOpenPoint={openPoint}
      onOpenReport={openReport}
    />
  )
  const beside: HqPlusWorkBeside | null = inProgress
    ? {
        goals: shown?.projects ?? [],
        draw: (repoIds) => (
          <div className="hqs-cell" ref={joinSideScroll}>
            {part({ projects: shown?.projects.filter(({ repoId }) => repoIds.includes(repoId)) })}
          </div>
        ),
        foot: shown ? (
          <div className="hqs-cell" ref={joinSideScroll}>
            <HqPlusProgressAccepted
              accepted={shown.accepted}
              lines={lines}
              words={words}
              owner={owner}
              onOpenPoint={openPoint}
              onOpenReport={openReport}
            />
            {part({ ...shown, projects: [] })}
          </div>
        ) : null
      }
    : null

  return (
    <>
      <div className="hqs-bar" ref={bar} data-beside={inProgress || undefined}>
        {inProgress ? (
          <div className="hqs-head">
            {approves > 0 ? (
              <button type="button" className="hqs-approve" onClick={onShowApproves}>
                {translate('auto.hqProgress.approves', 'Approve: {{waiting}}', {
                  waiting: approves
                })}
              </button>
            ) : null}
            {shown && shown.projects.length > 0 ? (
              <div className="hqs-cell hqs-strip" ref={joinSideScroll}>
                <div className="hqg">
                  <HqPlusProgressStages words={words} />
                </div>
              </div>
            ) : shown ? (
              <p className="hqg-note">{words.empty}</p>
            ) : reason === undefined ? (
              <p className="hqg-note" role="status">
                {translate('auto.hqProgress.loading', 'Reading the stages…')}
              </p>
            ) : null}
          </div>
        ) : null}
        <HqPlusModeSwitch
          modes={[
            { id: 'chats', label: translate('auto.hqProgress.modeChats', 'Chats') },
            { id: 'progress', label: translate('auto.hqProgress.modeProgress', 'Progress') }
          ]}
          active={mode}
          label={translate('auto.hqProgress.treeMode', 'What stands beside the chats')}
          onMode={pick}
        />
      </div>
      <div className="hqs-view">
        {inProgress ? (
          <>
            {opening && (opening.state !== 'opened' || next) ? (
              <div className="hqs-note" role="status">
                {opening.state === 'opening' ? (
                  <span>
                    {translate('auto.hqProgress.opening', 'Opening “{{chat}}”…', {
                      chat: opening.chat.name
                    })}
                  </span>
                ) : null}
                {opening.state === 'failed' ? (
                  <span className="hqp-error">
                    {translate('auto.hqProgress.openFailed', 'Couldn’t open “{{chat}}”', {
                      chat: opening.chat.name
                    })}
                  </span>
                ) : null}
                {next ? (
                  <>
                    <span>
                      {translate(
                        'auto.hqProgress.movedOn',
                        '“{{from}}” passed its work on to “{{to}}”',
                        { from: opening.chat.name, to: next.name }
                      )}
                    </span>
                    <button type="button" className="hqp-link" onClick={() => void openChat(next)}>
                      {translate('auto.hqProgress.openNext', 'Open “{{to}}”', { to: next.name })}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="hqp-link"
                  data-ghost="true"
                  aria-label={translate('auto.hqProgress.hide', 'Hide')}
                  onClick={() => setOpening(null)}
                >
                  ×
                </button>
              </div>
            ) : null}
            {said || chatless ? (
              <div className="hqs-note" role="status">
                <span className={said?.failed ? 'hqp-error' : undefined}>
                  {said?.text ??
                    translate('auto.hqProgress.noChat', 'No chat is recorded for “{{task}}”', {
                      task: chatless
                    })}
                </span>
                <button
                  type="button"
                  className="hqp-link"
                  data-ghost="true"
                  aria-label={translate('auto.hqProgress.hide', 'Hide')}
                  onClick={() => {
                    hush()
                    setChatless(null)
                  }}
                >
                  ×
                </button>
              </div>
            ) : null}
            {reason === undefined ? null : (
              <p className="hqs-note hqp-error" role="alert">
                {readAt === null
                  ? translate(
                      'auto.hqProgress.readFailed',
                      'Couldn’t read the stages: {{reason}}',
                      {
                        reason
                      }
                    )
                  : translate(
                      'auto.hqProgress.notUpdated',
                      'Not updated since {{time}}: {{reason}}',
                      { time: headquartersTime(readAt, locale), reason }
                    )}
              </p>
            )}
          </>
        ) : null}
        {children(beside)}
      </div>
    </>
  )
}
