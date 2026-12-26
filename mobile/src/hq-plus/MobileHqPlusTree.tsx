// Custom build (P7a): «Chats | Progress» over the phone's Feed.
import type { ComponentProps, ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { HqPlusModeSwitch } from '../../../src/shared/hq-plus-views/HqPlusTopBar'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileHqProgress } from './MobileHqProgress'

export type HqpTree = 'chats' | 'progress'

export function MobileHqPlusTree({
  shown,
  tree,
  onTree,
  children,
  ...progress
}: {
  /** Only the Board has the two. */
  shown: boolean
  tree: HqpTree
  onTree: (tree: HqpTree) => void
  children?: ReactNode
} & Omit<ComponentProps<typeof MobileHqProgress>, 'onShowApproves'>) {
  const t = useMobileTranslation()
  const dark = useMobileColorScheme() === 'dark'
  const inProgress = shown && tree === 'progress'
  return (
    <View style={styles.fill}>
      {shown ? (
        <div className={hqPlusRootClass(dark, 'hqp-phone-rows hqp-phone-tree')}>
          <HqPlusModeSwitch
            modes={[
              { id: 'chats', label: t('hqProgress.modeChats', 'Chats') },
              { id: 'progress', label: t('hqProgress.modeProgress', 'Progress') }
            ]}
            active={tree}
            label={t('hqProgress.treeMode', 'What stands beside the chats')}
            onMode={onTree}
          />
        </div>
      ) : null}
      {inProgress ? (
        <MobileHqProgress {...progress} onShowApproves={() => onTree('chats')} />
      ) : null}
      {/* Kept under Progress: what is typed and unfolded in the Feed stays. */}
      <View style={inProgress ? styles.hidden : styles.fill}>{children}</View>
    </View>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 }, hidden: { display: 'none' } })
