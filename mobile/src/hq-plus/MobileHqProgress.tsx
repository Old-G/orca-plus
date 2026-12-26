// Custom build (P7a, owner 25.12): Progress on the phone — the Mac's own lines, a press opens the chat or
// the report, Done and its undoing go to the Mac (P7b).
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { hqBoardOfRoom, type HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqProgressPoint, HqProgressTask } from '../../../src/shared/hq-progress'
import { buildHqProgress } from '../../../src/shared/hq-progress-build'
import { hqProgressInRoom, hqProgressTaskOpens } from '../../../src/shared/hq-progress-screen'
import { headquartersTime } from '../../../src/shared/hq-plus-views/headquarters-copy'
import {
  HqPlusProgress,
  HqPlusProgressAccepted
} from '../../../src/shared/hq-plus-views/HqPlusProgress'
import { hqProgressLines } from '../../../src/shared/hq-plus-views/hq-progress-colors'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { hqSpaceShows, type HqSpace } from '../../../src/shared/hq-spaces'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import { hqWikiPageRead } from '../hq/hq-messenger-operations'
import { errorText, useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { hqpStyles } from './hq-plus-phone-theme'
import { hqProgressDoneWords, hqProgressWords } from './mobile-hq-progress-words'
import { MobileHqProgressNotes } from './MobileHqProgressNotes'
import {
  HQ_PROGRESS_OLD_HOST,
  hqProgressPageRead,
  mobileHqProgressChats,
  readMobileHqProgress
} from './use-mobile-hq-progress'
import { useMobileHqProgressChat } from './use-mobile-hq-progress-chat'
import { useMobileHqProgressDone } from './use-mobile-hq-progress-done'

/** Two reads missed: a request without a link waits for it instead of failing. */
const SILENT_MS = 75_000

type Page = { path: string; markdown?: string; error?: string }

export function MobileHqProgress({
  client,
  hostId,
  chats,
  wire,
  spaces,
  room,
  now,
  approves,
  onShowApproves,
  onNavigate,
  onLink
}: {
  client: RpcClient | null
  hostId: string | undefined
  chats: readonly HqChatWireItem[]
  /** The Mac's own feed: its rooms' chats are the ones counted. */
  wire: HqBoardWire | null
  spaces: HqSpace[]
  room: string | null
  now: number
  approves: number
  onShowApproves: () => void
  onNavigate: (href: string) => void
  onLink: (url: string) => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const dark = useMobileColorScheme() === 'dark'
  const [focusedAt, setFocusedAt] = useState<number | null>(null)
  const active = focusedAt !== null
  const openIds = chats
    .flatMap((chat) => hqPlusPhoneChatSession(chat) ?? [])
    .toSorted()
    .join(' ')
  const asked = useRef(openIds)
  const readOpen = useCallback(
    (from: RpcClient) => readMobileHqProgress(from, asked.current.split(' ').filter(Boolean)),
    []
  )
  useLayoutEffect(() => {
    asked.current = openIds
  }, [openIds])
  const { state, refresh } = useMobileHqPoll(client, readOpen, true, active)
  const lastIds = useRef(openIds)
  useEffect(() => {
    if (active && lastIds.current !== openIds) {
      refresh()
    }
    lastIds.current = openIds
  }, [active, openIds, refresh])
  const [page, setPage] = useState<Page | null>(null)
  const pageAsked = useRef(0)
  const words = hqProgressWords(t, locale)
  const { said, openChat, sayChatless, drop, hide, leave } = useMobileHqProgressChat({
    client,
    hostId,
    chats,
    noTitle: words.noTitle,
    onNavigate
  })

  useFocusEffect(
    useCallback(() => {
      setFocusedAt(Date.now())
      return () => {
        setFocusedAt(null)
        leave()
      }
    }, [leave])
  )
  useEffect(() => {
    pageAsked.current += 1
    drop()
    setPage(null)
  }, [client, room, drop])

  const read = state.status === 'ready' ? state.value : null
  const inFeed = useMemo(() => {
    const feed = hqBoardOfRoom(wire, room)
    if (!feed) {
      return chats.filter(({ repoId }) =>
        hqSpaceShows(spaces, room ?? undefined, { repoId: repoId ?? null })
      )
    }
    const runs = [...feed.active, ...feed.other].flatMap((project) => project.runs)
    const keys = new Set([...runs.flatMap(({ rows }) => rows), ...feed.loose].map(({ key }) => key))
    return chats.filter(({ key }) => keys.has(key))
  }, [wire, room, chats, spaces])
  const progress = useMemo(
    () =>
      read &&
      hqProgressInRoom(
        buildHqProgress({
          works: read.facts.works,
          stages: read.facts.tasks,
          chats: mobileHqProgressChats(inFeed, read.continues),
          ownChats: read.facts.chats,
          projects: read.projects,
          now
        }),
        (ref) => hqSpaceShows(spaces, room ?? undefined, ref)
      ),
    [read, inFeed, spaces, room, now]
  )
  const press = useMobileHqProgressDone({ client, read, refresh })
  const drawn = {
    lines: hqProgressLines(progress?.projects.map(({ key }) => key) ?? []),
    words,
    owner: {
      words: hqProgressDoneWords(t, locale),
      busy: press.busy,
      onOpenTask: (task: HqProgressTask) => openTask(task),
      onDone: press.done,
      onReturn: press.giveBack
    },
    onOpenPoint: (point: HqProgressPoint, task: HqProgressTask) => openPoint(point, task),
    onOpenReport: (path: string) => openPage(path)
  }

  const openPage = (path: string): void => {
    pageAsked.current += 1
    drop()
    if (/^https?:\/\//i.test(path)) {
      onLink(path)
      return
    }
    if (!client) {
      return
    }
    const mine = pageAsked.current
    const show = (next: Page): void => {
      if (mine === pageAsked.current) {
        setPage(next)
      }
    }
    show({ path })
    // Why two: a recorded report is any HQ page by its path from HQ; a plan comes with its whole path.
    const read = /^([/\\]|[a-z]:)/i.test(path)
      ? runRpcOperation(client, hqProgressPageRead, { path })
      : runRpcOperation(client, hqWikiPageRead, { path })
    void read
      .then((reply) =>
        show(reply.ok ? { path, markdown: reply.markdown } : { path, error: reply.error })
      )
      .catch((error: unknown) => show({ path, error: errorText(error) }))
  }

  const openPoint = (point: HqProgressPoint, task: HqProgressTask): void => {
    if (point.chat) {
      void openChat(point.chat.sessionId, task.title)
    } else if (point.page) {
      openPage(point.page)
    }
  }
  const openTask = (task: HqProgressTask): void => {
    const opens = hqProgressTaskOpens(task)
    if (opens.kind === 'chat') {
      void openChat(opens.sessionId, task.title)
      return
    }
    if (opens.kind === 'page') {
      openPage(opens.page)
    }
    if (opens.kind === 'nothing' || opens.chatless) {
      sayChatless(task.title ?? words.noTitle)
    }
  }

  const readAt = state.status === 'ready' ? state.loadedAt : null
  const silent =
    readAt !== null && focusedAt !== null && now - Math.max(readAt, focusedAt) > SILENT_MS
  const failure =
    state.status === 'error' ? state.message : state.status === 'ready' ? state.failure : undefined
  const reason =
    failure === HQ_PROGRESS_OLD_HOST
      ? t('hqProgress.oldHost', 'this Orca+ does not send the plans yet, it needs an update')
      : (failure ?? (silent ? t('hqProgress.noAnswer', 'no answer from your computer') : undefined))

  return (
    <View style={styles.fill}>
      <MobileHqProgressNotes
        chat={said}
        done={press.said}
        onHideChat={hide}
        onHideDone={press.hush}
        onOpenChat={(sessionId, name) => void openChat(sessionId, name)}
      />
      {page ? (
        <ScrollView contentContainerStyle={styles.page}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              pageAsked.current += 1
              drop()
              setPage(null)
            }}
            style={styles.back}
          >
            <Text style={hqpStyles.link}>‹ {t('hqProgress.modeProgress', 'Progress')}</Text>
          </Pressable>
          <Text style={hqpStyles.hint}>{page.path.split(/[\\/]/).at(-1)}</Text>
          {page.error !== undefined ? (
            <Text style={hqpStyles.error}>
              {t('hqProgress.pageFailed', 'Couldn’t open the report: {{reason}}', {
                reason: page.error
              })}
            </Text>
          ) : page.markdown === undefined ? (
            <Text style={hqpStyles.hint}>{t('hqProgress.pageLoading', 'Opening the report…')}</Text>
          ) : (
            <MobileMarkdown content={page.markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')} />
          )}
        </ScrollView>
      ) : null}
      <ScrollView style={page ? styles.hidden : null} contentContainerStyle={styles.lines}>
        {approves > 0 ? (
          <Pressable accessibilityRole="button" onPress={onShowApproves} style={styles.approve}>
            <Text style={hqpStyles.link}>
              {t('hqProgress.approves', 'Approve: {{waiting}}', { waiting: approves })}
            </Text>
          </Pressable>
        ) : null}
        {reason !== undefined ? (
          <Text accessibilityRole="alert" style={[hqpStyles.error, styles.note]}>
            {readAt === null
              ? t('hqProgress.readFailed', 'Couldn’t read the stages: {{reason}}', { reason })
              : t('hqProgress.notUpdated', 'Not updated since {{time}}: {{reason}}', {
                  time: headquartersTime(readAt, locale),
                  reason
                })}
          </Text>
        ) : null}
        {progress ? (
          <div className={hqPlusRootClass(dark, 'hqp-phone-rows')}>
            <HqPlusProgress
              progress={{ ...progress, chatsWithoutTask: 0, lastAt: null }}
              {...drawn}
            />
            <HqPlusProgressAccepted accepted={progress.accepted} {...drawn} />
            <HqPlusProgress bare progress={{ ...progress, projects: [] }} {...drawn} />
          </div>
        ) : reason === undefined ? (
          <Text style={[hqpStyles.hint, styles.note]}>
            {t('hqProgress.loading', 'Reading the stages…')}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  lines: { paddingTop: 4, paddingBottom: 40 },
  page: { paddingHorizontal: 16, paddingBottom: 40, gap: 8 },
  back: { minHeight: 44, justifyContent: 'center' },
  approve: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18 },
  note: { paddingHorizontal: 18, paddingVertical: 8 }
})
