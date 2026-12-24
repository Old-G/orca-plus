// Custom build (hq-plus-views): the Mac's top line of HQ+ on the phone page, with ☰ before it. Nothing of
// React Native here, so the desktop's tests can hold it against the Mac's.
import type { ReactNode } from 'react'
import {
  HqPlusModeSwitch,
  HqPlusRoomTab,
  HqPlusTopBar,
  hqPlusRoomStyle
} from '../../../src/shared/hq-plus-views/HqPlusTopBar'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'

export type MobileTopButton = { label: string; icon: ReactNode; onPress: () => void }

function TopButton({ label, icon, onPress, count }: MobileTopButton & { count?: number }) {
  return (
    <button type="button" className="hqp-icon" aria-label={label} onClick={onPress}>
      {icon}
      {count ? <em>{count}</em> : null}
    </button>
  )
}

export function MobileHqPlusTop<Mode extends string>({
  dark,
  menu,
  waiting,
  rooms,
  room,
  onRoom,
  newRoom,
  modes,
  mode,
  onMode,
  words,
  tools
}: {
  dark: boolean
  menu: MobileTopButton
  /** «Your move» on ☰. */
  waiting: number
  rooms: readonly { slug: string | null; name: string; color: string | null; count: number }[]
  room: string | null
  onRoom: (slug: string | null) => void
  newRoom: { label: string; onPress: () => void }
  modes: readonly { id: Mode; label: string }[]
  mode: Mode
  onMode: (mode: Mode) => void
  words: { rooms: string; layout: string }
  tools: readonly MobileTopButton[]
}) {
  return (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows hqp-phone-top')}>
      <HqPlusTopBar
        lead={<TopButton {...menu} count={waiting} />}
        rooms={
          <div className="hqp-rooms" role="group" aria-label={words.rooms}>
            {rooms.map(({ slug, name, color, count }) => {
              const tab = (
                <HqPlusRoomTab
                  key="_all"
                  name={name}
                  label={name}
                  count={count}
                  active={slug === room}
                  onPick={() => onRoom(slug)}
                />
              )
              return slug === null ? (
                tab
              ) : (
                <span key={slug} className="hqp-room-wrap" style={hqPlusRoomStyle(color)}>
                  {tab}
                </span>
              )
            })}
            <button
              type="button"
              className="hqp-room hqp-room-add"
              aria-label={newRoom.label}
              onClick={newRoom.onPress}
            >
              +
            </button>
          </div>
        }
        modes={
          <HqPlusModeSwitch modes={modes} active={mode} label={words.layout} onMode={onMode} />
        }
        tail={
          <div className="hqp-meter">
            {tools.map((tool) => (
              <TopButton key={tool.label} {...tool} />
            ))}
          </div>
        }
      />
    </div>
  )
}
