// Custom build (hq): Orca+'s HQ. Custom build (hq-plus-ui, B4 29.11): HQ+ is the only HQ — the classic
// screen is gone.
import { useHqWebSettings } from './use-hq-web-settings'
import { HqPlusScreen } from '../hq-plus/HqPlusScreen'

export default function HqScreen(): React.JSX.Element {
  useHqWebSettings()
  return <HqPlusScreen />
}
