// Custom build (headquarters): the sign beside a status word on the phone overview.
import {
  Activity,
  Bell,
  CircleDashed,
  CircleQuestionMark,
  CircleStop,
  Clock3,
  UserX
} from 'lucide-react-native'
import type { OverviewStatus } from '../../../src/shared/hq-overview'
import type { OverviewPalette } from './hq-overview-phone-theme'

const SIGNS = {
  needs: CircleQuestionMark,
  stopped: CircleStop,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  reminder: Bell,
  quiet: CircleDashed
} as const

export function StatusSign({
  status,
  palette,
  size = 14,
  color = palette.status[status].fg
}: {
  status: OverviewStatus
  palette: OverviewPalette
  size?: number
  color?: string
}) {
  const Sign = SIGNS[status]
  return <Sign size={size} color={color} strokeWidth={2.2} />
}
