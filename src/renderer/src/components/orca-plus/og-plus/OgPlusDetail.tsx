import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { OgRow } from './og-plus-data'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { openHqChatInProject } from '../hq/hq-chat-actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { openHqScreen, openSelectedRoute, routerScope } from '../hq/hq-view'
import { OgPlusWork } from './OgPlusWork'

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

export function OgPlusDetail({
  row,
  inspect,
  workMessage
}: {
  row: OgRow
  inspect: (item: OgRow) => void
  workMessage: string | null
}) {
  const { chat, related, inboxId, noteId } = row
  const { userMessage, agentMessage, routeTarget } = row
  const scope = useAppStoreFields(['settings', 'activeOrcaProfileId'], routerScope)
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
      {!!row.reviews?.length && (
        <div className="space-y-2">
          <h3>Отчёты к решению · {row.reviews.length}</h3>
          {row.reviews.map((report) => (
            <div key={report.key} className="og-box">
              <strong>{report.title}</strong>
              {report.evidence && <p>Проверка · {report.evidence}</p>}
              <small>Ожидает принятия в HQ+</small>
            </div>
          ))}
        </div>
      )}
      {row.works?.length ? (
        <OgPlusWork works={row.works} />
      ) : (
        related && !row.reviews?.length && <p>{workMessage ?? 'Открытых дел нет'}</p>
      )}
      {row.questions?.map((question) => (
        <div className="og-box" key={question}>
          <div className="hqp-hl">Вопрос</div>
          {question}
        </div>
      ))}
      {row.body && !row.works && !row.counts && !chat && (
        <p className="whitespace-pre-wrap">{row.body}</p>
      )}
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
        <details>
          <summary className="cursor-pointer">Переписки и вопросы · {related.length}</summary>
          {row.counts && (
            <small className="block py-2">
              {Object.entries(row.counts)
                .map(([label, n]) => `${label} · ${n}`)
                .join('  /  ')}
            </small>
          )}
          {related.map((item) => (
            <button
              className="og-box mt-2 w-full"
              type="button"
              key={item.id}
              onClick={() => inspect(item)}
            >
              <small>{item.badge}</small>
              <strong className="line-clamp-2">{item.title}</strong>
              <small className="line-clamp-2">{item.body || item.address}</small>
            </button>
          ))}
        </details>
      )}
      {routeTarget && (
        <Button
          variant="outline"
          onClick={() => {
            if (!openSelectedRoute(routeTarget, scope)) {
              toast.error('Карточка недоступна. Обновите список.')
            }
          }}
        >
          Открыть в Router HQ+ <ArrowRight />
        </Button>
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
