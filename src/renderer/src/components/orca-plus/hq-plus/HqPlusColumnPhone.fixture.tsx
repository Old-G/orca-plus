import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import { HqPlusActivityLog } from './HqPlusActivityLog'
import { HqPlusBoardColumn } from './HqPlusBoardDock'
import { HqPlusLayoutSwitch } from './HqPlusLayoutSwitch'
import { HqPlusProjectFeed } from './HqPlusProjectFeed'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'
import { HqPlusRooms } from './HqPlusRooms'
import { hqPlusColumnSample } from './hq-plus-column-sample'
import { HqPlusTopBar } from '../../../../../shared/hq-plus-views/HqPlusTopBar'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import './hq-plus-map.css'
import '../../../../../shared/hq-plus-views/hq-plus-work.css'
import '../../../../../shared/hq-plus-views/hq-plus-board.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import './hq-plus-graphite-light.css'

const NOW = new Date(2026, 11, 22, 18, 50).getTime()
const { feed, activity } = hqPlusColumnSample(NOW)
const nothing = (): null => null

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a still picture reads only these.
const ctx = {
  now: NOW,
  flashId: null,
  queue: {},
  roomName: nothing,
  chatItem: nothing,
  closerOf: nothing,
  showChat: () => {},
  newChat: nothing,
  openInOrca: nothing,
  personName: nothing,
  waitsOf: () => [],
  log: {
    hqPath: null,
    hqWorktreeId: null,
    now: NOW,
    newKeys: '',
    selectedId: null,
    markSeen: () => {},
    onChanged: () => {},
    onSelect: () => {},
    setExpanded: () => {},
    openLink: () => {},
    onScope: () => {},
    onOpenReport: () => {},
    onNotNow: () => {},
    openChat: nothing,
    roomColor: nothing,
    projectColor: nothing,
    chatOf: nothing,
    chatStatus: nothing,
    chatWaitsOn: nothing,
    closeChat: nothing,
    openPane: nothing,
    isOpenChat: () => false,
    isExpanded: () => false,
    isNew: () => false,
    tileOfRepo: () => ({ letters: 'AC', color: null })
  }
} as unknown as HqPlusProjectCardContext

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tabs read only these.
const spaces = [
  { slug: 'personal', name: 'Personal', color: '#22c55e', isDefault: true },
  { slug: 'acme', name: 'Acme', color: '#3b82f6' }
] as HqSpace[]

const screen = (width: number) =>
  defineFixture({
    width,
    render: () => (
      <div className="hq-plus" style={{ position: 'static', height: 1400, maxHeight: 'none' }}>
        <HqPlusTopBar
          rooms={
            <HqPlusRooms
              spaces={spaces}
              active={null}
              allLabel="All"
              countOf={(slug) => (slug === 'personal' ? 0 : 3)}
              onPick={() => {}}
            />
          }
          modes={<HqPlusLayoutSwitch layout="board" onLayout={() => {}} />}
          tail={<div className="hqp-meter" />}
        />
        <div className="hqp-body" data-board="true">
          <section className="hqp-side-wrap hqp-feed hqb-feed">
            <HqPlusBoardColumn
              activity={
                <HqPlusActivityLog
                  items={activity}
                  openChat={(id) => (id ? () => {} : null)}
                  openRouter={() => {}}
                />
              }
              window={<HqPlusProjectFeed feed={feed} filter="all" onFilter={() => {}} ctx={ctx} />}
              dockFeed={feed}
              ctx={ctx}
            />
          </section>
        </div>
      </div>
    )
  })

export const mac = screen(1000)
/** The phone's width: what the phone's column and top line are compared with. */
export const macNarrow = screen(390)
