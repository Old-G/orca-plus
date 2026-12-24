// Custom build (hq-plus-two-screens): Headquarters | Board | Map beside the rooms, and the Map layout's crumb
// line: where the owner is, each step but the last a way back.
import { translate } from '@/i18n/i18n'
import { HqPlusModeSwitch } from '../../../../../shared/hq-plus-views/HqPlusTopBar'
import type { HqPlusMode } from './hq-plus-layout'

export type HqPlusMapCrumb = { id: string; label: string; go: (() => void) | null }

export function HqPlusMapCrumbs({
  crumbs,
  esc
}: {
  crumbs: readonly HqPlusMapCrumb[]
  /** What Esc closes now; null when nothing is open. */
  esc: string | null
}): React.JSX.Element {
  return (
    <nav className="hqm-crumbs" aria-label="Where you are">
      {crumbs.map((crumb, index) => {
        const last = index === crumbs.length - 1
        return (
          <span key={crumb.id} className="hqm-crumb">
            {last || !crumb.go ? (
              <span className={last ? 'cur' : ''}>{crumb.label}</span>
            ) : (
              <button type="button" onClick={crumb.go}>
                {crumb.label}
              </button>
            )}
            {last ? null : <span aria-hidden="true">›</span>}
          </span>
        )
      })}
      {esc ? <span className="hqm-esc">ESC closes {esc}</span> : null}
    </nav>
  )
}

export function HqPlusLayoutSwitch({
  layout,
  onLayout
}: {
  layout: HqPlusMode
  onLayout: (layout: HqPlusMode) => void
}): React.JSX.Element {
  return (
    <HqPlusModeSwitch
      label="HQ+ layout"
      active={layout}
      modes={[
        {
          id: 'headquarters',
          label: 'Headquarters',
          tip: 'Work, decisions and goals with the native chat'
        },
        {
          id: 'board',
          label: translate('auto.hqPlus.layout.board', 'Board'),
          tip: translate(
            'auto.hqPlus.layout.boardTip',
            'Feed on the left, chat tree in the middle, the open chat on the right'
          )
        },
        {
          id: 'map',
          label: translate('auto.hqPlus.layout.map', 'Map'),
          tip: translate(
            'auto.hqPlus.layout.mapTip',
            'The room as a map: sources, projects, people'
          )
        }
      ]}
      onMode={onLayout}
    />
  )
}
