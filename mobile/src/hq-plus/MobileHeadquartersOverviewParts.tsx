// Custom build (headquarters): the status of an open work, as a chip.
import { Text, View } from 'react-native'
import type { OverviewStatus } from '../../../src/shared/hq-overview'
import type { OverviewPalette } from './hq-overview-phone-theme'
import { useHeadquartersLook } from './mobile-headquarters-look'
import { overviewStyles as styles } from './mobile-headquarters-overview-styles'
import { StatusSign } from './MobileHeadquartersStatusSign'

export function StatusChip({
  status,
  palette
}: {
  status: OverviewStatus
  palette: OverviewPalette
}) {
  const { words } = useHeadquartersLook()
  const tone = palette.status[status]
  return (
    <View style={[styles.statusChip, { backgroundColor: tone.soft }]}>
      <StatusSign status={status} palette={palette} size={13} />
      <Text style={[styles.statusChipLabel, { color: tone.fg }]}>{words.statuses[status]}</Text>
    </View>
  )
}
