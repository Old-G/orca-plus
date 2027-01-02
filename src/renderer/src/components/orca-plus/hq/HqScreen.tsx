// Custom build (headquarters): keep the classic layout engines off the Lite path.
import { lazy, Suspense, useEffect, useState } from 'react'
import type { HqPlusScreen } from '../hq-plus/HqPlusScreen'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { useHqWebSettings } from './use-hq-web-settings'
import { useHqSpaces } from './use-hq-spaces'
import { useRouterVisit } from './hq-view'
import { useRequestedHqCard } from './hq-card-request'
import { useHqPlusLayout } from '../hq-plus/hq-plus-layout'
import { useHqPlusData } from '../hq-plus/use-hq-plus-data'

const RouterVisit = lazy(() => import('../hq-plus/HqRouterVisit'))
const loadClassic = () =>
  import('../hq-plus/HqPlusScreen').then((m) => ({ default: m.HqPlusScreen }))
const Classic = lazy(loadClassic)
const Headquarters = lazy(() =>
  import('../hq-plus/HeadquartersScreen').then((m) => ({ default: m.HeadquartersScreen }))
)

function BoardPending() {
  return (
    <div role="status" className="space-y-3 p-4 text-sm text-muted-foreground">
      <span>Loading Feed…</span>
      {[0, 1, 2].map((key) => (
        <div key={key} className="h-24 rounded-xl border bg-card" />
      ))}
    </div>
  )
}

export default function HqScreen(): React.JSX.Element {
  const visit = useRouterVisit()
  return visit ? <RouterVisit visit={visit} /> : <StandardHq />
}

function StandardHq() {
  useHqWebSettings()
  const path = useAppStoreKey('settings', (settings) => settings?.hqPath)
  return <HqLayouts key={path ?? ''} />
}

function HqLayouts() {
  const spaces = useHqSpaces()
  const room = useAppStoreKey('settings', (settings) => settings?.hqActiveSpace ?? null)
  const layout = useHqPlusLayout()
  const [loaded, setLoaded] = useState<typeof HqPlusScreen | null>(null)
  // Keep the last delta and tree while in Headquarters, without mounting the dock or polling.
  const data = useHqPlusData(undefined, room, layout !== 'headquarters')
  useEffect(() => {
    if (loaded || layout !== 'headquarters' || document.hidden) {
      return
    }
    let stopped = false
    const preload = window.setTimeout(() => {
      void loadClassic()
        .then((mod) => {
          if (!stopped) {
            setLoaded(() => mod.default)
          }
        })
        .catch(() => undefined)
    }, 200)
    return () => {
      stopped = true
      window.clearTimeout(preload)
    }
  }, [layout, loaded])
  // Why: a removed room mounts no Board, so nothing else could take the owner to the card.
  const roomGone = room !== null && !spaces.active && spaces.spaces.length > 0
  const leaveRoom = useRequestedHqCard() !== null && roomGone
  const { setActive } = spaces
  useEffect(() => {
    if (leaveRoom) {
      setActive(null)
    }
  }, [leaveRoom, setActive])
  const Selected = loaded ?? Classic
  const pending = layout === 'board' ? <BoardPending /> : null
  return (
    <Suspense fallback={pending}>
      {layout === 'headquarters' ? (
        <Headquarters key={room ?? ''} spaces={spaces} room={room} />
      ) : room && !spaces.active ? (
        <div className="p-4 text-sm">
          <p>Waiting for the selected room…</p>
          <Button variant="outline" onClick={() => spaces.setActive(null)}>
            Show all rooms
          </Button>
        </div>
      ) : (
        <Selected layout={layout} spaces={spaces} data={data} />
      )}
    </Suspense>
  )
}
