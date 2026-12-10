// Custom build (paper-theme): HQ+'s theme menu next to Brain — Dark, Paper, Graphite light (owner 10.12), Auto: Paper at low brightness (owner 07.11,
// macOS only), Auto: Paper on battery, Auto: follow macOS (owner, 06.11; «follow system» elsewhere). The pill shows the icon of what is on screen now.
import { Moon, Sun } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import { isGraphiteLight } from '../../../../../shared/orca-plus-graphite-light'
import { setOrcaPlusThemeMode } from './orca-plus-theme-actions'
import {
  orcaPlusThemeModes,
  themeModeOf,
  useThemeAuto,
  type OrcaPlusThemeMode
} from './orca-plus-theme-mode'

export function orcaPlusThemeModeLabel(mode: OrcaPlusThemeMode): string {
  switch (mode) {
    case 'dark':
      return translate('auto.orcaPlus.theme.dark', 'Dark')
    case 'paper':
      return translate('auto.orcaPlus.theme.paper', 'Paper')
    case 'graphite-light':
      return translate('auto.orcaPlus.theme.graphiteLight', 'Graphite light')
    case 'auto-brightness':
      return translate('auto.orcaPlus.theme.autoBrightness', 'Auto: Paper at low brightness')
    case 'auto-battery':
      return translate('auto.orcaPlus.theme.autoBattery', 'Auto: Paper on battery')
    case 'auto-system':
      return getShortcutPlatform() === 'darwin'
        ? translate('auto.orcaPlus.theme.autoSystem', 'Auto: follow macOS')
        : translate('auto.orcaPlus.theme.autoSystemOther', 'Auto: follow system')
  }
}

export function OrcaPlusThemeMenu(): React.JSX.Element {
  const theme = useAppStore((s) => s.settings?.theme ?? 'system')
  const graphiteLight = useAppStore((s) => isGraphiteLight(s.settings))
  const auto = useThemeAuto()
  const dark = useDocumentDarkTheme()
  const mode = themeModeOf(theme, auto, graphiteLight)
  const label = translate('auto.orcaPlus.theme.menu', 'Theme: {{mode}}', {
    mode: orcaPlusThemeModeLabel(mode)
  })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="hqp-pill hqp-theme-btn" aria-label={label} title={label}>
          {dark ? <Moon size={13} aria-hidden="true" /> : <Sun size={13} aria-hidden="true" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="hq-plus-pop min-w-56">
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => setOrcaPlusThemeMode(value as OrcaPlusThemeMode)}
        >
          {orcaPlusThemeModes(getShortcutPlatform()).map((item) => (
            <DropdownMenuRadioItem key={item} value={item}>
              {orcaPlusThemeModeLabel(item)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
