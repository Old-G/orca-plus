// Custom build (B5, owner 29.11 «Метро», X3 variant A): HQ+'s Metro view — the Work view's data as a
// metro map. «Needs you» on top, then a line per lead: the lead is the line's hub, each chat it started a
// row of stations (Worker · Review · Merged · Done), and the ball sits with whoever moves next — yellow
// in the You column when it is the owner's turn. A train opens its chat on the right, as in Work.
// C3b (owner 30.11, «в Артефакте был именно тот вид»): drawn as the v3 mock-up draws it — one SVG, a
// trunk from You through the router to the lead, branches fanning up and down to each chat's row.
import { translate } from '@/i18n/i18n'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import type { HqPlusWorkModel, HqPlusWorkRun } from './hq-plus-work-view'
import { NeedCard, type HqPlusWorkActions } from './HqPlusWork'
import {
  HQ_PLUS_METRO_STAGES,
  HQ_PLUS_METRO_W,
  HQ_PLUS_METRO_X,
  hqPlusMetroLayout,
  hqPlusMetroLineName,
  hqPlusMetroLineTone,
  type HqPlusMetroLineBox
} from './hq-plus-metro-model'
import { HqPlusMetroTask, clip, pressable } from './HqPlusMetroTask'

const X = HQ_PLUS_METRO_X
// The line name shares its baseline with the first chat's caption at X.work + 18; past ~32 letters (plus the
// project tag) it would run into it, so it is cut and the full name sits in the tooltip.
const LINE_NAME_MAX = 32
const COLUMNS: [keyof typeof X, string, string][] = [
  ['you', 'auto.hqPlus.metro.you', 'You'],
  ['router', 'auto.hqPlus.metro.router', 'Router'],
  ['lead', 'auto.hqPlus.metro.leads', 'Leads'],
  ['work', 'auto.hqPlus.metro.worker', 'Worker'],
  ['review', 'auto.hqPlus.metro.review', 'Review'],
  ['merged', 'auto.hqPlus.metro.merged', 'Merged'],
  ['done', 'auto.hqPlus.metro.done', 'Done']
]

function LineName({
  run,
  box,
  tone,
  actions
}: {
  run: HqPlusWorkRun
  box: HqPlusMetroLineBox
  tone: string
  actions: HqPlusWorkActions
}): React.JSX.Element {
  if (run.hub) {
    return <HubName hub={run.hub} box={box} tone={tone} slug={actions.slugOf(run.hub)} />
  }
  const name =
    (run.leadSession ? actions.nameOf(run.leadSession) : null) ??
    translate('auto.hqPlus.work.closedLead', 'A closed chat')
  return (
    <text x={184} y={box.y0 + 8} className="hqmt-ln" fill={tone}>
      <title>{name}</title>
      {clip(hqPlusMetroLineName(name), LINE_NAME_MAX)}
      <tspan className="hqmt-ln-proj">{`  · ${translate('auto.hqPlus.work.leadNotOpen', 'not open')}`}</tspan>
    </text>
  )
}

function HubName({
  hub,
  box,
  tone,
  slug
}: {
  hub: HqChatItem
  box: HqPlusMetroLineBox
  tone: string
  slug: string
}): React.JSX.Element {
  const title = useHqChatTitle(hub)
  return (
    <text x={184} y={box.y0 + 8} className="hqmt-ln" fill={tone}>
      <title>{title}</title>
      {clip(hqPlusMetroLineName(title), LINE_NAME_MAX)}
      <tspan className="hqmt-ln-proj">{`  · ${slug}`}</tspan>
    </text>
  )
}

function Line({
  run,
  box,
  tone,
  layer,
  actions
}: {
  run: HqPlusWorkRun
  box: HqPlusMetroLineBox
  tone: string
  layer: 'base' | 'link' | 'top'
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const stations = metroStations(run)
  const hub = run.hub
  const tasks = stations.map((row, index) => (
    <HqPlusMetroTask
      key={row.item.key}
      row={row}
      y={box.rows[index]}
      trunk={box.trunk}
      tone={tone}
      layer={layer}
      actions={actions}
    />
  ))
  if (layer === 'link') {
    return <g>{tasks}</g>
  }
  if (layer === 'base') {
    return (
      <g>
        <LineName run={run} box={box} tone={tone} actions={actions} />
        <path
          d={`M92,${box.trunk} L${X.lead},${box.trunk}`}
          fill="none"
          stroke={tone}
          strokeWidth={7}
          strokeLinecap="round"
        />
        {stations.length === 0 ? (
          <text x={X.lead + 24} y={box.trunk + 4} className="hqmt-who">
            {translate('auto.hqPlus.metro.noStations', 'No chats on this line yet')}
          </text>
        ) : null}
        {tasks}
      </g>
    )
  }
  // The lead's stations: a dashed dot for the closed lead that handed over, a ring for the open one.
  const closed = run.lead === null
  // Tasks after the hub, so a ball held by the lead sits on its ring, as in the mock-up.
  return (
    <g>
      {closed ? (
        <circle
          cx={hub ? X.lead - 24 : X.lead}
          cy={box.trunk}
          r={5.5}
          fill="var(--hqp-bg)"
          stroke="var(--hqp-faint)"
          strokeWidth={2}
          strokeDasharray="2 2"
        />
      ) : null}
      {hub ? (
        <g
          {...pressable(translate('auto.hqPlus.metro.openLead', 'Lead chat'), () =>
            actions.onOpen(hub)
          )}
        >
          <circle
            cx={X.lead}
            cy={box.trunk}
            r={11}
            fill="var(--hqp-bg)"
            stroke={tone}
            strokeWidth={4}
            className="hqmt-ring"
            data-picked={actions.picked === hub.key ? 'true' : undefined}
          />
          <text x={X.lead} y={box.trunk + 28} textAnchor="middle" className="hqmt-who">
            {translate('auto.hqPlus.metro.lead', 'Lead')}
          </text>
        </g>
      ) : null}
      {tasks}
    </g>
  )
}

/** Why the lead's own row is left out: the lead is the line's hub. C3: `hub` is `lead` or its successor. */
function metroStations(run: HqPlusWorkRun): HqPlusTreeRow[] {
  const hub = run.hub
  return hub ? run.rows.filter((row) => row.item.key !== hub.key) : run.rows
}

function MetroMap({
  runs,
  actions
}: {
  runs: HqPlusWorkRun[]
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const { lines, height } = hqPlusMetroLayout(runs.map((run) => metroStations(run).length))
  const tones = runs.map((_, index) => `var(--hqp-${hqPlusMetroLineTone(index)})`)
  const layer = (name: 'base' | 'link' | 'top'): React.JSX.Element[] =>
    runs.map((run, index) => (
      <Line
        key={run.key}
        run={run}
        box={lines[index]}
        tone={tones[index]}
        layer={name}
        actions={actions}
      />
    ))
  return (
    <svg
      className="hqmt-svg"
      viewBox={`0 0 ${HQ_PLUS_METRO_W} ${height}`}
      role="img"
      aria-label={translate(
        'auto.hqPlus.metro.mapLabel',
        'Lines: leads, their chats and who has the ball'
      )}
    >
      {COLUMNS.map(([key, id, fallback]) => (
        <text key={key} x={X[key]} y={30} textAnchor="middle" className="hqmt-col">
          {translate(id, fallback).toUpperCase()}
        </text>
      ))}
      <text x={X.state} y={30} className="hqmt-col">
        {translate('auto.hqPlus.metro.state', 'State').toUpperCase()}
      </text>
      {HQ_PLUS_METRO_STAGES.map((stage) => (
        <line
          key={stage}
          x1={X[stage]}
          x2={X[stage]}
          y1={42}
          y2={height - 10}
          className="hqmt-grid"
        />
      ))}
      <rect x={24} y={44} width={68} height={height - 56} rx={16} className="hqmt-term" />
      <rect x={150} y={44} width={20} height={height - 56} rx={10} className="hqmt-router" />
      {layer('base')}
      {layer('link')}
      {layer('top')}
      <text x={X.you} y={66} textAnchor="middle" className="hqmt-you">
        {translate('auto.hqPlus.metro.you', 'You')}
      </text>
    </svg>
  )
}

function Dot({ kind }: { kind: string }): React.JSX.Element {
  return <i className="hqmt-lg" data-kind={kind} aria-hidden="true" />
}

export function HqPlusMetro({
  model,
  actions,
  pinned,
  newChat
}: {
  model: HqPlusWorkModel
  actions: HqPlusWorkActions
  /** «👾 Router», as in Work. */
  pinned?: React.ReactNode
  newChat?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="hqw hqmt" aria-label={translate('auto.hqPlus.layout.metro', 'Metro')}>
      {newChat || pinned ? (
        <div className="hqw-pin">
          {newChat ? <div className="hqw-bar">{newChat}</div> : null}
          {pinned}
        </div>
      ) : null}
      {model.needsYou.length > 0 ? (
        <section className="hqw-needs">
          <div className="hqw-needs-h">
            {translate('auto.hqPlus.work.needsYou', 'NEEDS YOU · {{count}}', {
              count: model.needsYou.length
            })}
          </div>
          <div className="hqw-needs-list">
            {model.needsYou.map((item) => (
              <NeedCard key={item.key} item={item} actions={actions} />
            ))}
          </div>
        </section>
      ) : null}
      <section className="hqmt-mapbox">
        <div className="hqmt-legend">
          <span>
            <Dot kind="you" />
            {translate('auto.hqPlus.metro.legendYou', 'your move')}
          </span>
          <span>
            <Dot kind="lead" />
            {translate('auto.hqPlus.metro.legendLead', 'lead’s move')}
          </span>
          <span>
            <Dot kind="chat" />
            {translate('auto.hqPlus.metro.legendChat', 'chat works on its own')}
          </span>
          <span>
            <Dot kind="person" />
            {translate('auto.hqPlus.metro.legendPerson', 'waiting on a person')}
          </span>
          <span>
            <Dot kind="late" />
            {translate('auto.hqPlus.metro.legendLate', 'waiting over 30 min')}
          </span>
          <span>
            <Dot kind="closed" />
            {translate('auto.hqPlus.metro.legendClosed', 'chat closed')}
          </span>
        </div>
        {model.runs.length === 0 ? (
          <p className="hqp-empty hqp-quiet">
            {translate(
              'auto.hqPlus.work.empty',
              'No chat has started others yet. A lead chat and its workers show here.'
            )}
          </p>
        ) : (
          <MetroMap runs={model.runs} actions={actions} />
        )}
      </section>
    </div>
  )
}
