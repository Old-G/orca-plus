// Custom build (P7a, owner 25.12): Progress on the phone — the Mac's own lines, a press opens the chat or
// the report. Reading only: Done stays on the Mac.
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqProgressPoint, HqProgressTask } from '../../../src/shared/hq-progress'
import { buildHqProgress } from '../../../src/shared/hq-progress-build'
import { hqProgressInRoom, hqProgressTaskOpens } from '../../../src/shared/hq-progress-screen'
import { headquartersTime } from '../../../src/shared/hq-plus-views/headquarters-copy'
import { HqPlusProgress } from '../../../src/shared/hq-plus-views/HqPlusProgress'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { hqSpaceShows, type HqSpace } from '../../../src/shared/hq-spaces'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import { hqChatSessionHref } from '../hq/MobileHqChatList'
import { hqWikiPageRead } from '../hq/hq-messenger-operations'
import { errorText, useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqPlusPhoneChatOf, hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { hqpStyles } from './hq-plus-phone-theme'
import { hqProgressDoneWords, hqProgressWords } from './mobile-hq-progress-words'
import { reopenHqChat } from './reopen-hq-chat'
import {
  HQ_PROGRESS_OLD_HOST,
  hqProgressChatPlace,
  hqProgressPageRead,
  mobileHqProgressChats,
  readMobileHqProgress
} from './use-mobile-hq-progress'

/** Two reads missed: a request without a link waits for it instead of failing. */
const SILENT_MS = 75_000
const NOT_BUSY: ReadonlySet<string> = new Set()

type Page = { path: string; markdown?: string; error?: string }
type Said = { kind: 'opening' | 'failed' | 'chatless'; name: string; sessionId?: string }

export function MobileHqProgress({
  client,
  hostId,
  chats,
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
  const [said, setSaid] = useState<Said | null>(null)
  const [page, setPage] = useState<Page | null>(null)
  const press = useRef(0)

  useFocusEffect(
    useCallback(() => {
      setFocusedAt(Date.now())
      return () => {
        // Why: a chat still on its way must not open over what the owner went to.
        press.current += 1
        setFocusedAt(null)
        setSaid(null)
      }
    }, [])
  )
  useEffect(() => {
    press.current += 1
    setSaid(null)
    setPage(null)
  }, [client, room])

  const read = state.status === 'ready' ? state.value : null
  const progress = useMemo(
    () =>
      read &&
      hqProgressInRoom(
        buildHqProgress({
          works: read.facts.works,
          stages: read.facts.tasks,
          chats: mobileHqProgressChats(chats, read.continues),
          ownChats: read.facts.chats,
          projects: read.projects,
          now
        }),
        (ref) => hqSpaceShows(spaces, room ?? undefined, ref)
      ),
    [read, chats, spaces, room, now]
  )
  const words = hqProgressWords(t, locale)

  const openPage = (path: string): void => {
    press.current += 1
    setSaid(null)
    if (/^https?:\/\//i.test(path)) {
      onLink(path)
      return
    }
    if (!client) {
      return
    }
    const mine = press.current
    const show = (next: Page): void => {
      if (mine === press.current) {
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

  /** The recorded chat itself, never the one its work went on to. */
  const openChat = async (sessionId: string, title: string | null): Promise<void> => {
    if (said?.kind === 'opening' && said.sessionId === sessionId) {
      return
    }
    press.current += 1
    const mine = press.current
    const current = (): boolean => mine === press.current
    setSaid(null)
    const listed = hqPlusPhoneChatOf(chats, sessionId)
    const name = listed?.title || title || words.noTitle
    const href = listed && hostId ? hqChatSessionHref(hostId, listed) : null
    if (href) {
      onNavigate(href)
      return
    }
    setSaid({ kind: 'opening', name, sessionId })
    let opened: string | null = null
    try {
      const place = client && (await runRpcOperation(client, hqProgressChatPlace, { sessionId }))
      if (client && hostId && place?.worktreeId && current()) {
        const { worktreeId } = place
        opened = await reopenHqChat({ client, current, hostId, sessionId, worktreeId })
      }
    } catch {
      opened = null
    }
    if (!current()) {
      return
    }
    setSaid(opened ? null : { kind: 'failed', name })
    if (opened) {
      onNavigate(opened)
    }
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
      setSaid({ kind: 'chatless', name: task.title ?? words.noTitle })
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

  const note =
    said?.kind === 'opening'
      ? t('hqProgress.opening', 'Opening “{{chat}}”…', { chat: said.name })
      : said?.kind === 'failed'
        ? t('hqProgress.openFailed', 'Couldn’t open “{{chat}}”', { chat: said.name })
        : said
          ? t('hqProgress.noChat', 'No chat is recorded for “{{task}}”', { task: said.name })
          : null

  return (
    <View style={styles.fill}>
      {note ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t('hqProgress.hide', 'Hide')}
          onPress={() => setSaid((last) => (last?.kind === 'opening' ? last : null))}
          style={styles.note}
        >
          <Text style={said?.kind === 'failed' ? hqpStyles.error : hqpStyles.hint}>{note}</Text>
        </Pressable>
      ) : null}
      {page ? (
        <ScrollView contentContainerStyle={styles.page}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              press.current += 1
              setSaid(null)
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
              // The chats without a task and what he accepted come with Done.
              progress={{ ...progress, accepted: [], chatsWithoutTask: 0 }}
              words={words}
              owner={{
                words: hqProgressDoneWords(t, locale),
                busy: NOT_BUSY,
                onOpenTask: openTask
              }}
              onOpenPoint={openPoint}
              onOpenReport={openPage}
            />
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
