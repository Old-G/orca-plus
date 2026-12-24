// Custom build (phone-hq): the Mac's Headquarters in the phone's own scroller, with the cards no work holds.
import { useCallback, useRef, type ReactNode } from 'react'
import { RefreshControl, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { HeadquartersPhone } from '../../../src/shared/hq-plus-views/HeadquartersPhone'
import { useOverviewPalette } from './hq-overview-phone-theme'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHeadquartersLook } from './mobile-headquarters-look'
import { LooseCards } from './MobileHeadquartersCards'

const NO_CARDS: HqPlusCard[] = []

export function MobileHeadquartersOverview({
  mode = null,
  onNotice,
  cards,
  loose = NO_CARDS,
  focus,
  focused = 0,
  inboxContext,
  search,
  now,
  recentWorkId,
  drafts,
  onSearch,
  onOpen,
  onRefresh
}: {
  /** Why there are no works to show. The screen is the same one, so what was picked or typed stays. */
  mode?: 'loading' | 'unsupported' | 'error' | null
  /** The way out of an error or of an older Mac. */
  onNotice?: () => void
  cards: HeadquartersCard[]
  /** Open cards that belong to no work. */
  loose?: HqPlusCard[]
  focus?: string
  /** Grows when a loose card is picked elsewhere: the list goes to its top. */
  focused?: number
  inboxContext?: HqpFeedContext
  search: string | null
  now: number
  /** The work whose details were open last: marked so the owner finds the place again. */
  recentWorkId: string | null
  /** The chats with an unsent text on the Mac. */
  drafts: ReadonlySet<string>
  onSearch: (query: string | null) => void
  onOpen: (workId: string) => void
  onRefresh: () => void
}) {
  const palette = useOverviewPalette()
  const t = useMobileTranslation()
  const { words, ...shared } = useHeadquartersLook()
  const notice =
    mode === 'loading'
      ? t('headquarters.loading', 'Loading work…')
      : mode === 'error'
        ? t('headquarters.loadFailure', 'Couldn’t load work for this room.')
        : mode === 'unsupported'
          ? t(
              'headquarters.updateMac',
              'Update the Mac app to use Headquarters. You can still open the Board.'
            )
          : null
  const insets = useSafeAreaInsets()
  const list = useRef<ScrollViewInstance>(null)
  const onTop = useCallback(() => list.current?.scrollTo({ y: 0, animated: false }), [])
  const query = search ?? ''
  const wanted = query.trim().toLowerCase()
  const asked = loose.filter(
    (row) =>
      !wanted ||
      [row.title, row.body, row.project].some((text) => text?.toLowerCase().includes(wanted))
  )
  return (
    <View style={styles.root} testID="mobile-hq-overview">
      <HeadquartersPhone
        {...shared}
        words={
          mode === 'unsupported'
            ? { ...words, retry: t('headquarters.openBoard', 'Open Board') }
            : words
        }
        notice={notice}
        retry={mode === 'loading' ? undefined : onNotice}
        cards={cards}
        query={query}
        onQuery={(value) => onSearch(value || null)}
        current={recentWorkId}
        drafts={drafts}
        onPick={(card) => onOpen(card.workId)}
        now={now}
        focused={focused}
        onTop={onTop}
        between={(section, filter) =>
          inboxContext &&
          asked.length &&
          (section === 'Feed' || section === 'Decisions') &&
          (filter === 'all' || filter === 'needs') ? (
            <LooseCards
              rows={asked}
              focus={focus}
              focused={focused}
              ctx={inboxContext}
              palette={palette}
            />
          ) : null
        }
        scroll={(children: ReactNode) => (
          <ScrollView
            ref={list}
            style={styles.root}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={[styles.list, { paddingBottom: 28 + insets.bottom }]}
            refreshControl={<RefreshControl refreshing={false} onRefresh={onRefresh} />}
          >
            {children}
          </ScrollView>
        )}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  list: { paddingHorizontal: 16 }
})
