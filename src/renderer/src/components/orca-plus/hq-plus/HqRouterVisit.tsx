import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { useNow } from '@/lib/window-activity/use-now'
import { pulseBellChangeTouches } from '../../../../../shared/pulse-bell-change'
import { readHqSpaces } from '../../../../../shared/hq-spaces'
import { hqRouterModeOf } from '../../../../../shared/hq-router-mode'
import type { currentRouterVisit } from '../hq/hq-view'
import { openHqScreen, routerScope, showPlus, expireRouterVisit } from '../hq/hq-view'
import { hqInboxCardId, useHqCardSettling } from './hq-card-settling'
import { useHqPlusRootClass } from './hq-plus-theme'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'
import { HqPlusTakePanel } from './HqPlusTakePanel'
import type { HqPlusRouterEntry } from './hq-plus-router'
import { followRoute, selectedRoute } from './hq-router-visit'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import './hq-plus-graphite-light.css'

type Visit = Exclude<ReturnType<typeof currentRouterVisit>, null | 'expired'>

async function read(visit: Visit) {
  const { target, scope } = visit
  if (useAppStore.getState().activeView !== 'hq' || routerScope(useAppStore.getState()) !== scope) {
    return null
  }
  const [items, rooms] = await Promise.all([
    window.api.pulseBell.list(),
    target.room ? window.api.runtime.call({ method: 'hqProjects.spaces' }) : null
  ])
  const state = useAppStore.getState()
  if (!state.settings || state.activeView !== 'hq' || routerScope(state) !== scope) {
    return null
  }
  return selectedRoute(target, items, {
    repos: state.repos,
    spaces: rooms?.ok ? readHqSpaces(rooms.result) : [],
    room: state.settings.hqActiveSpace ?? null,
    manual: hqRouterModeOf(state.settings).mode === 'manual'
  })
}

function Card({ visit }: { visit: Visit }) {
  const [card, setCard] = useState<HqPlusRouterEntry | null>(null)
  const [pick, setPick] = useState(false)
  const [missing, setExpired] = useState(false)
  const expired = missing || !!visit.stale
  const { settling } = useHqCardSettling()
  const now = useNow(60_000)
  const reload = useRef<() => void>(() => {})
  useEffect(() => {
    if (visit.stale) {
      return
    }
    const watcher = followRoute(
      () => read(visit),
      (fresh) => {
        if (!fresh) {
          setExpired(true)
          return
        }
        // A verified unchanged item keeps the native picker's draft.
        setCard((previous) => previous ?? fresh)
      }
    )
    const update = () => {
      void watcher.refresh()
    }
    reload.current = update
    const unsubscribe = window.api.pulseBell.onChanged((change) => {
      if (pulseBellChangeTouches(change, ['inbox'])) {
        update()
      }
    })
    const timer = window.setInterval(update, 20_000)
    update()
    return () => {
      reload.current = () => {}
      watcher.stop()
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [visit])
  useEffect(() => {
    if (expired && !pick) {
      expireRouterVisit(visit)
    }
  }, [expired, pick, visit])
  if (expired && !pick) {
    return null
  }
  if (!card) {
    return <p role="status">Проверяем карточку…</p>
  }
  const pending = settling.has(hqInboxCardId(card.item.id))
  if (!pick && pending) {
    return <p role="status">Карточка обрабатывается</p>
  }
  if (pick) {
    return (
      <HqPlusTakePanel
        item={card.item}
        expired={expired || pending}
        onCancel={() => setPick(false)}
        onSent={() => {
          setPick(false)
          return undefined
        }}
        onChanged={() => reload.current()}
      />
    )
  }
  const onTake = () => setPick(true)
  return 'reply' in card ? (
    <HqPlusRouterAnswerView routeOnly card={card} now={now} onTake={onTake} />
  ) : (
    <HqPlusRouterCardView routeOnly card={card} now={now} onTake={onTake} />
  )
}

export default function HqRouterVisit({ visit }: { visit: Visit | 'expired' }) {
  const root = useHqPlusRootClass()
  return (
    <div className={root}>
      <header className="flex flex-wrap items-center gap-4 border-b border-(--hqp-line) p-4">
        <Button variant="ghost" onClick={() => void showPlus('og')}>
          <ArrowLeft />
          Назад в OG+
        </Button>
        <strong>Router HQ+</strong>
        <Button className="ml-auto" variant="outline" onClick={() => openHqScreen()}>
          Открыть HQ+
        </Button>
      </header>
      <div className="scrollbar-sleek min-h-0 overflow-auto p-4">
        <div className="mx-auto max-w-3xl">
          {visit === 'expired' ? (
            <p role="status">
              Карточка изменилась или больше недоступна. Вернитесь в OG+ и проверьте входящие.
            </p>
          ) : (
            <Card visit={visit} />
          )}
        </div>
      </div>
    </div>
  )
}
