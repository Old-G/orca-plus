// Custom build (phone-hq): the same Headquarters while there are no works to show, so nothing jumps when they come.
import { StyleSheet, View } from 'react-native'
import { HeadquartersPhone } from '../../../src/shared/hq-plus-views/HeadquartersPhone'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHeadquartersLook } from './mobile-headquarters-look'

const NO_DRAFTS: ReadonlySet<string> = new Set()

export function MobileHeadquartersNotice({
  mode,
  search,
  now,
  onSearch,
  onPress
}: {
  mode: 'loading' | 'unsupported' | 'error'
  search: string | null
  now: number
  onSearch: (query: string | null) => void
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const { words, ...shared } = useHeadquartersLook()
  const notice =
    mode === 'loading'
      ? t('headquarters.loading', 'Loading work…')
      : mode === 'error'
        ? t('headquarters.loadFailure', 'Couldn’t load work for this room.')
        : t(
            'headquarters.updateMac',
            'Update the Mac app to use Headquarters. You can still open the Board.'
          )
  return (
    <View style={styles.root}>
      <HeadquartersPhone
        {...shared}
        words={
          mode === 'unsupported'
            ? { ...words, retry: t('headquarters.openBoard', 'Open Board') }
            : words
        }
        cards={[]}
        notice={notice}
        retry={mode === 'loading' ? undefined : onPress}
        query={search ?? ''}
        onQuery={(value) => onSearch(value || null)}
        current={null}
        drafts={NO_DRAFTS}
        onPick={() => undefined}
        now={now}
        scroll={(children) => <View style={styles.list}>{children}</View>}
      />
    </View>
  )
}

const styles = StyleSheet.create({ root: { flex: 1 }, list: { flex: 1, paddingHorizontal: 16 } })
