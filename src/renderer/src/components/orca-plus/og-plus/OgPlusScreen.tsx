import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useMemo, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Clock,
  Folder,
  History,
  ListChecks,
  MessageCircle,
  Notebook,
  RefreshCw,
  Search,
  Shuffle
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { openHqChatInProject } from '../hq/hq-chat-actions'
import { useHqChatList } from '../hq/use-hq-chat-list'
import { hqProjectInitials } from '../hq/hq-chat-list'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { useHqSpaces } from '../hq/use-hq-spaces'
import { openHqScreen } from '../hq/hq-view'
import { useHqPlusRootClass } from '../hq-plus/hq-plus-theme'
import { useHqPlusOpenChats } from '../hq-plus/hq-plus-close-chat'
import { useHqPlusData } from '../hq-plus/use-hq-plus-data'
import { useHqRouterSide } from '../hq-plus/HqPlusRouterMode'
import { ogRows, type OgRow } from './og-plus-data'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../hq-plus/hq-plus-graphite-light.css'
import './og-plus.css'

const sections = {
  chats: ['Чаты', MessageCircle],
  projects: ['Проекты', Folder],
  router: ['Router', Shuffle],
  decide: ['Решить', ListChecks],
  waiting: ['Ждём', Clock],
  promises: ['Обещал', Notebook],
  history: ['История', History],
  status: ['Система', Activity]
} as const
type Section = keyof typeof sections
const keys = Object.keys(sections) as Section[]
const dateOptions: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
}

export default function OgPlusScreen() {
  const settings = useAppStoreKey('settings')
  if (!settings) {
    return null
  }
  const room = settings.hqActiveSpace ?? null
  const remote = settings.activeRuntimeEnvironmentId
  if (remote || isWebClientLocation()) {
    return (
      <div className="p-6">
        OG+ доступен в локальном окне Orca+. Данные локального HQ здесь не загружаются.
      </div>
    )
  }
  return <LocalPage key={JSON.stringify([settings.hqPath, room])} room={room} />
}

function LocalPage({ room }: { room: string | null }) {
  const { spaces, active } = useHqSpaces()
  const open = useHqPlusOpenChats(useHqChatList().items)
  const side = useHqRouterSide()
  const pages = useHqProjectPages()
  const data = useHqPlusData(undefined, room)
  const { feed, sessions, waits, people, stats, chatLinks } = data
  const rows = useMemo(
    () =>
      ogRows(
        { feed, sessions, waits, people, stats, chatLinks },
        open,
        spaces,
        room,
        side === 'manual',
        pages.status === 'ready' ? pages.pages : []
      ),
    [feed, sessions, waits, people, stats, chatLinks, open, spaces, room, side, pages]
  )
  if (room && !active) {
    return <div className="p-6">Комната недоступна. Выберите комнату в HQ+.</div>
  }
  const state = data.error
    ? 'Ошибка обновления'
    : feed
      ? `Обновлено · ${uiDateTimeFormat(dateOptions).format(feed.now)}`
      : 'Загружаем…'
  return (
    <OgPage
      rows={rows}
      scope={active?.name ?? 'Все комнаты'}
      state={state}
      status={[
        {
          id: 'hq',
          project: null,
          title: 'HQ+',
          badge: state,
          at: feed?.now ?? 0,
          body: data.error || `Открытых чатов · ${rows.chats.length}`
        },
        {
          id: 'router',
          project: null,
          title: 'Router',
          badge: side ?? 'Выключен',
          at: 0,
          body: `Входящие · ${rows.router.length}`
        }
      ]}
      reload={data.reload}
    />
  )
}

function showChat(chat: NonNullable<OgRow['chat']>) {
  const state = useAppStore.getState()
  const tab = findChatTabOnHost(state, chat.worktreeId, chat.tab.entityId, 'local')
  if (
    state.activeView !== 'og' ||
    state.settings?.activeRuntimeEnvironmentId ||
    !tab ||
    tab.executionHostId !== chat.tab.executionHostId ||
    tab.id !== chat.tab.id ||
    isTabClosePending(tab.id) ||
    !openHqChatInProject({ ...chat, tab })
  ) {
    toast.error('Чат больше недоступен')
  }
}

type PageProps = {
  rows: ReturnType<typeof ogRows>
  status: OgRow[]
  scope: string
  state: string
  reload: () => void
}

export function OgPage({ rows, status, scope, state, reload }: PageProps) {
  const root = useHqPlusRootClass('og-page')
  const [section, setSection] = useState<Section>('chats')
  const [filterId, setProject] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState<string | null>(null)
  const project = rows.projects.some((p) => p.id === filterId) ? filterId : null
  const lists = { ...rows, status }
  const term = query.trim().toLowerCase()
  const candidates =
    section === 'chats' && term
      ? rows.chats.flatMap((row) => [row, ...(row.helpers ?? [])])
      : lists[section]
  const list = candidates.filter(
    (row) =>
      (!project || row.project?.toLowerCase() === project) &&
      (!term ||
        [
          row.title,
          row.project,
          row.address,
          row.body,
          row.badge,
          row.userMessage,
          row.agentMessage
        ].some((v) => v?.toLowerCase().includes(term)))
  )
  const parent =
    section === 'chats' && choice
      ? list.find((row) => row.helpers?.some((child) => child.id === choice))
      : undefined
  const selected =
    choice === null
      ? list[0]
      : (list.find((row) => row.id === choice) ??
        parent?.helpers?.find((child) => child.id === choice))
  const groups = new Map<string, OgRow[]>()
  for (const row of list) {
    const label = section === 'chats' ? (row.project ?? 'Чаты') : sections[section][0]
    const entries = groups.get(label) ?? []
    entries.push(row)
    groups.set(label, entries)
  }
  function navigate(next: Section, filter: string | null = null, id: string | null = null) {
    setSection(next)
    setProject(filter)
    setQuery('')
    setChoice(id)
  }
  function inspect(row: OgRow) {
    if (row.chat && section === 'chats') {
      setChoice(row.id)
      return
    }
    const next = keys.find((key) => lists[key].includes(row))
    if (next) {
      navigate(next, null, row.id)
    }
  }
  return (
    <div className={root}>
      <div className="og-grid" data-detail={!!choice && !!selected}>
        <nav className="scrollbar-sleek">
          <div className="og-scope">
            <strong>OG+</strong>
            <span className="truncate">{scope}</span>
          </div>
          {keys.map((key) => {
            const [label, Icon] = sections[key]
            return (
              <button
                type="button"
                key={key}
                aria-pressed={key === section}
                onClick={() => navigate(key, key === 'status' ? null : project)}
              >
                <Icon className="size-4" />
                {label}
                <span className="og-count">{lists[key].length}</span>
              </button>
            )
          })}
          <div className="og-projects">
            <h3 className="hqp-hl">Проекты</h3>
            <button type="button" aria-pressed={!project} onClick={() => navigate(section)}>
              <Folder className="size-4" />
              Все проекты
            </button>
            {rows.projects.map((p) => (
              <button
                type="button"
                key={p.id}
                aria-pressed={project === p.id}
                onClick={() => navigate('projects', p.id, p.id)}
              >
                <span className="og-mark">{hqProjectInitials(p.title)}</span>
                <span className="truncate">{p.title}</span>
              </button>
            ))}
          </div>
        </nav>
        <section className="flex min-h-0 min-w-0 flex-col">
          <header>
            <h2>
              {section === 'chats'
                ? 'Лента чатов'
                : section === 'router'
                  ? 'Входящие'
                  : sections[section][0]}
              <span className="og-count">{list.length}</span>
            </h2>
            <div className="mt-3 flex gap-2">
              <div className="relative min-w-0 grow">
                <Search className="absolute top-2.5 left-3 size-4" />
                <Input
                  type="search"
                  inset="leadingIcon"
                  aria-label="Поиск"
                  placeholder="Найти…"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setChoice(null)
                  }}
                />
              </div>
              {section !== 'status' && (
                <select
                  aria-label="Проект"
                  value={project ?? ''}
                  onChange={(e) => navigate(section, e.target.value || null)}
                  className="max-w-2/5 rounded-md border bg-(--hqp-bg-2) px-2 text-xs"
                >
                  <option value="">Все проекты</option>
                  {rows.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </header>
          <div className="scrollbar-sleek min-h-0 overflow-y-auto p-3" key={section + query}>
            {!list.length && <p className="p-3">{term ? 'Ничего не найдено' : 'Нет записей'}</p>}
            {Array.from(groups, ([name, entries]) => (
              <div key={name}>
                <div className="hqp-hl flex items-center gap-2 p-2">
                  {name}
                  <hr className="grow" />
                  {entries.length}
                </div>
                {entries.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="og-item"
                    aria-pressed={row === (parent ?? selected)}
                    onClick={() => setChoice(row.id)}
                  >
                    <span className="og-mark">{hqProjectInitials(row.project || row.title)}</span>
                    <span className="min-w-0 grow">
                      <strong className="block truncate">{row.title}</strong>
                      <small>
                        {[
                          row.chat?.agentType || row.project,
                          row.helpers && `Помощники · ${row.helpers.length}`,
                          row.at ? uiDateTimeFormat(dateOptions).format(row.at) : null
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <span className="og-count">{row.badge}</span>
                    {(row.body || row.address) && (
                      <small className="w-full truncate">
                        {section === 'router' ? row.address : row.body || row.address}
                      </small>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
        <article className="scrollbar-sleek" key={section + (selected?.id ?? '')}>
          <header className="flex items-center justify-between gap-2">
            <button type="button" className="og-back" onClick={() => setChoice(null)}>
              <ArrowLeft className="size-4" />
              Назад
            </button>
            <small>{state}</small>
            <Button variant="ghost" size="sm" onClick={reload}>
              <RefreshCw />
              Обновить
            </Button>
          </header>
          {parent && (
            <Button className="m-3" variant="ghost" onClick={() => setChoice(parent.id)}>
              <ArrowLeft />К основному чату
            </Button>
          )}
          {selected && <Detail row={selected} inspect={inspect} />}
        </article>
      </div>
    </div>
  )
}

function Detail({ row, inspect }: { row: OgRow; inspect: (item: OgRow) => void }) {
  const [expanded, setExpanded] = useState(false)
  const { chat, related, inboxId, noteId } = row
  const { userMessage, agentMessage } = row
  return (
    <div className="og-detail">
      <div className="flex items-center justify-between gap-2">
        <span className="hqp-hl">
          {row.project} {chat?.agentType}
        </span>
        <span className="og-count">{row.badge}</span>
      </div>
      <h2>{row.title}</h2>
      {chat && (
        <>
          <div className="og-box">
            <div className="hqp-hl">Следующий шаг</div>
            <strong className="block">
              {row.next ||
                (chat.group === 'working'
                  ? 'Дождаться ответа агента'
                  : 'Уточнить следующий шаг в чате')}
            </strong>
          </div>
          <Button variant="outline" onClick={() => showChat(chat)}>
            Перейти в чат <ArrowRight />
          </Button>
          {row.helpers && (
            <details className="og-box">
              <summary className="cursor-pointer">
                Помощники · {row.helpers.length}
                {row.helpers.some((h) => h.chat?.group === 'needs') && ' · Нужен ответ'}
              </summary>
              {row.helpers.map((helper) => (
                <button
                  type="button"
                  className="og-box block w-full"
                  key={helper.id}
                  onClick={() => inspect(helper)}
                >
                  <small>{helper.badge}</small>
                  <strong className="block">{helper.title}</strong>
                </button>
              ))}
            </details>
          )}
          {(userMessage || agentMessage) && (
            <div className="og-box">
              <div className="hqp-hl">Последние реплики</div>
              {userMessage && (
                <p className="scrollbar-sleek max-h-48 overflow-y-auto whitespace-pre-wrap">
                  <strong>Запрос</strong>
                  <br />
                  {userMessage}
                </p>
              )}
              {agentMessage && (
                <p className="scrollbar-sleek max-h-48 overflow-y-auto whitespace-pre-wrap">
                  <strong>{chat.agentType}</strong>
                  <br />
                  {agentMessage}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {row.counts && (
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(row.counts).map(([title, n]) => (
            <div className="og-box" key={title}>
              <strong className="block text-2xl">{n}</strong>
              <small>{title}</small>
            </div>
          ))}
        </div>
      )}
      {row.questions?.map((question) => (
        <div className="og-box" key={question}>
          <div className="hqp-hl">Вопрос</div>
          {question}
        </div>
      ))}
      {row.body && !row.counts && !chat && <p className="whitespace-pre-wrap">{row.body}</p>}
      {row.address && (
        <div className="og-box">
          <div className="hqp-hl">Адрес</div>
          <strong>{row.address}</strong>
        </div>
      )}
      {row.why && (
        <div>
          <h3>Почему сюда</h3>
          {row.why}
        </div>
      )}
      {related && (
        <>
          <h3>Работы и вопросы · {related.length}</h3>
          {related.slice(0, expanded ? related.length : 5).map((item) => (
            <button className="og-box" type="button" key={item.id} onClick={() => inspect(item)}>
              <small>{item.badge}</small>
              <strong className="line-clamp-2">{item.title}</strong>
              <small className="line-clamp-2">{item.body || item.address}</small>
            </button>
          ))}
          {related.length > 5 && (
            <Button variant="outline" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Свернуть' : `Показать все · ${related.length}`}
            </Button>
          )}
        </>
      )}
      {inboxId && (
        <Button
          variant="outline"
          onClick={() => openHqScreen('today', { inbox: (item) => item.id === inboxId })}
        >
          Открыть в HQ+ <ArrowRight />
        </Button>
      )}
      {noteId && (
        <Button variant="outline" onClick={() => openHqScreen('waiting', { noteId })}>
          Открыть в HQ+ <ArrowRight />
        </Button>
      )}
    </div>
  )
}
