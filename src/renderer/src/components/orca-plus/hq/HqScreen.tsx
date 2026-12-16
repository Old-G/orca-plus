// Custom build (headquarters): keep the legacy surface, its readers and layout engines off the Lite path.
import { lazy, Suspense } from 'react'
import { useHqWebSettings } from './use-hq-web-settings'
import { useHqPlusLayout } from '../hq-plus/hq-plus-layout'

const Classic = lazy(() =>
  import('../hq-plus/HqPlusScreen').then((m) => ({ default: m.HqPlusScreen }))
)
const Headquarters = lazy(() =>
  import('../hq-plus/HeadquartersScreen').then((m) => ({ default: m.HeadquartersScreen }))
)

export default function HqScreen(): React.JSX.Element {
  useHqWebSettings()
  const layout = useHqPlusLayout()
  return (
    <Suspense fallback={null}>
      {layout === 'headquarters' ? <Headquarters /> : <Classic />}
    </Suspense>
  )
}
