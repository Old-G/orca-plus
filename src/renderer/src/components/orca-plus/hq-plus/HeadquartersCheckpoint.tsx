// Custom build (headquarters)
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { HeadquartersCheckpoint } from '../../../../../shared/hq-plus-views/HeadquartersCheckpoint'
import { headquartersWorkWords } from './headquarters-overview-copy'

export function WorkCheckpoint({
  card,
  children
}: {
  card: HeadquartersCard
  children?: React.ReactNode
}) {
  return (
    <HeadquartersCheckpoint card={card} words={headquartersWorkWords()}>
      {children}
    </HeadquartersCheckpoint>
  )
}
