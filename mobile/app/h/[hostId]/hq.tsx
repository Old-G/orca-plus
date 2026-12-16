import { useLocalSearchParams } from 'expo-router'
import { MobileWebShellScreen } from '../../../src/mobile-web-shell/MobileWebShellScreen'
import { PageRouteUnavailableScreen } from '../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../src/mobile-web-shell/routing/shell-screen-route'
import { firstParam } from '../../../src/navigation/route-param-reader'

/** Custom build (hq-mobile): HQ exists only in the desktop's page, in `accounts.tsx`'s shape. */
export default function MobileHqRoute() {
  const params = useLocalSearchParams<{ hostId?: string | string[]; workId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const workId = firstParam(params.workId)
  const route = hostId
    ? shellScreenRoute({
        pathname: `/h/${encodeURIComponent(hostId)}/hq`,
        ...(workId ? { params: { workId } } : {})
      })
    : null
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  return <MobileWebShellScreen key={shellScreenRouteKey(route)} hostId={hostId} route={route} />
}
