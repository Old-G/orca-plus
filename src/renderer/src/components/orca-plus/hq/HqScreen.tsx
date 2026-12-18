// Custom build (headquarters): keep the classic layout engines off the Lite path.
import { lazy, Suspense, useEffect } from 'react'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { useHqWebSettings } from './use-hq-web-settings'
import { useHqSpaces } from './use-hq-spaces'
import { useHqPlusLayout } from '../hq-plus/hq-plus-layout'
import { useHqPlusData } from '../hq-plus/use-hq-plus-data'

const loadClassic = () =>
  import('../hq-plus/HqPlusScreen').then((m) => ({ default: m.HqPlusScreen }))
const Classic = lazy(loadClassic)
const Headquarters = lazy(() =>
  import('../hq-plus/HeadquartersScreen').then((m) => ({ default: m.HeadquartersScreen }))
)

function BoardPending() {
  return (
    <div role="status" className="space-y-3 p-4 text-sm text-muted-foreground">
      <span>Loading Board…</span>
      {[0, 1, 2].map((key) => (
        <div key={key} className="h-24 rounded-xl border bg-card" />
      ))}
    </div>
  )
}

export default function HqScreen(): React.JSX.Element {
  useHqWebSettings()
  const path = useAppStore((s) => s.settings?.hqPath)
  return <HqLayouts key={path ?? ''} />
}

function HqLayouts() {
  const spaces = useHqSpaces()
  const room = useAppStore((s) => s.settings?.hqActiveSpace ?? null)
  const layout = useHqPlusLayout()
  // Keep the last delta and tree while in Headquarters, without mounting the dock or polling.
  const data = useHqPlusData(undefined, room, layout !== 'headquarters')
  useEffect(() => {
    if (layout !== 'headquarters' || document.hidden) {
      return
    }
    const preload = window.setTimeout(() => void loadClassic().catch(() => undefined), 350)
    return () => window.clearTimeout(preload)
  }, [layout])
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
        <Classic layout={layout} spaces={spaces} data={data} />
      )}
    </Suspense>
  )
}
