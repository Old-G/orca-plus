// Custom build (phone-hq): what the phone brings to the shared Headquarters screen — signs, words, theme.
import {
  Activity,
  Bell,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleQuestionMark,
  CircleStop,
  Clock3,
  FolderKanban,
  Inbox,
  Layers,
  Target,
  UserX,
  X
} from 'lucide-react-native'
import type { HeadquartersIcons } from '../../../src/shared/hq-plus-views/HeadquartersFilters'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { headquartersWords } from './mobile-headquarters-copy'

const icons = {
  Feed: Inbox,
  Decisions: CircleQuestionMark,
  Goals: Target,
  Projects: FolderKanban,
  Agents: Bot,
  needs: CircleQuestionMark,
  stopped: CircleStop,
  waiting: Clock3,
  going: Activity,
  unled: UserX,
  reminder: Bell,
  quiet: CircleDashed,
  done: CircleCheck,
  overview: Layers,
  opened: ChevronDown,
  folded: ChevronRight,
  clear: X
} as HeadquartersIcons

export function useHeadquartersLook() {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const dark = useMobileColorScheme() === 'dark'
  return {
    icons,
    words: headquartersWords(t, intlLocaleFor(locale)),
    look: hqPlusRootClass(dark, 'hqp-phone-rows hqp-phone-hq')
  }
}
