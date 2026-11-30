// Custom build (B5, owner 29.11 «Метро», X3 variant A): HQ+'s Metro view — the Work view's data as a
// metro map. «Needs you» on top, then a line per lead: the lead is the line's hub, each chat it started a
// row of stations (Worker · Review · Merged · Done), and the ball sits with whoever moves next — yellow
// in the You column when it is the owner's turn. A row opens its chat on the right, as in Work.
import { translate } from '@/i18n/i18n'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusShortAge } from './hq-plus-short-age'
import { hqPlusMrOf, type HqPlusWorkModel, type HqPlusWorkRun } from './hq-plus-work-view'
import { NeedCard, lastReportOf, type HqPlusWorkActions } from './HqPlusWork'
import {
  HQ_PLUS_METRO_STAGES,
  hqPlusMetroBallColumn,
  hqPlusMetroLineTone,
  hqPlusMetroStop,
  type HqPlusMetroColumn,
  type HqPlusMetroStage
} from './hq-plus-metro-model'
import { useHqPlusChatChip } from './use-hq-plus-chat-chip'

function stageLabel(stage: HqPlusMetroStage): string {
  switch (stage) {
    case 'review':
      return translate('auto.hqPlus.metro.review', 'Review')
    case 'merged':
      return translate('auto.hqPlus.metro.merged', 'Merged')
    case 'done':
      return translate('auto.hqPlus.metro.done', 'Done')
    default:
      return translate('auto.hqPlus.metro.worker', 'Worker')
  }
}

function Ball({ mine, late }: { mine: boolean; late: boolean }): React.JSX.Element {
  return (
    <span
      className="hqmt-ball"
      data-you={mine ? 'true' : undefined}
      data-late={late ? 'true' : undefined}
      aria-hidden="true"
    />
  )
}

function StationRow({
  row,
  actions
}: {
  row: HqPlusTreeRow
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const { item } = row
  const title = useHqChatTitle(item)
  const { chip, reply } = useHqPlusChatChip(item, actions.now, true)
  const report = lastReportOf(item, reply)
  const waitsOn = actions.waitOf(item)
  const stop = hqPlusMetroStop({
    title,
    group: item.group,
    report,
    mr: hqPlusMrOf(reply ?? item.card?.lastAgentMessage),
    waitsOnPerson: waitsOn !== null,
    sortAt: item.sortAt ?? null,
    now: actions.now
  })
  const ball = hqPlusMetroBallColumn(stop)
  const reached = HQ_PLUS_METRO_STAGES.indexOf(stop.stage)
  const cell = (column: HqPlusMetroColumn): React.JSX.Element | null =>
    ball === column ? <Ball mine={column === 'you'} late={stop.late} /> : null
  const state =
    stop.holder === 'person' && waitsOn
      ? translate('auto.hqPlus.metro.waitsFor', 'Waits for {{who}}', {
          who: waitsOn.who ?? translate('auto.hqPlus.side.someone', 'someone')
        })
      : (chip?.label ?? translate('auto.hqPlus.side.nothing', 'Idle'))
  return (
    <button
      type="button"
      className="hqmt-row"
      data-holder={stop.holder}
      aria-current={actions.picked === item.key ? 'true' : undefined}
      title={report ?? title}
      onClick={() => actions.onOpen(item)}
    >
      <span className="hqmt-c hqmt-you">{cell('you')}</span>
      <span className="hqmt-c hqmt-lead">{cell('lead')}</span>
      <span className="hqmt-name">
        <span className="hqmt-tt">{title}</span>
        <span className="hqmt-proj" style={{ color: actions.colorOf(item) ?? undefined }}>
          {actions.slugOf(item)}
        </span>
      </span>
      {HQ_PLUS_METRO_STAGES.map((stage, index) => (
        <span
          key={stage}
          className="hqmt-c hqmt-st"
          data-reached={index <= reached ? 'true' : undefined}
          data-at={index === reached ? 'true' : undefined}
          data-first={index === 0 ? 'true' : undefined}
        >
          <i className="hqmt-dot" aria-hidden="true" />
          {cell(stage)}
        </span>
      ))}
      <span className="hqmt-state">
        {cell('state')}
        <span className="hqp-badge" data-tone={chip?.tone}>
          {state}
        </span>
        <span className="hqmt-age">
          {item.sortAt ? hqPlusShortAge(item.sortAt, actions.now) : ''}
        </span>
      </span>
    </button>
  )
}

function LineName({ run, actions }: { run: HqPlusWorkRun; actions: HqPlusWorkActions }) {
  return run.hub ? (
    <LeadTitle lead={run.hub} />
  ) : (
    <span className="hqmt-ln">
      {(run.leadSession ? actions.nameOf(run.leadSession) : null) ??
        translate('auto.hqPlus.work.closedLead', 'A closed chat')}
    </span>
  )
}

function LeadTitle({ lead }: { lead: HqChatItem }): React.JSX.Element {
  return <span className="hqmt-ln">{useHqChatTitle(lead)}</span>
}

function Line({
  run,
  index,
  actions
}: {
  run: HqPlusWorkRun
  index: number
  actions: HqPlusWorkActions
}): React.JSX.Element {
  // Why the lead's own row is left out: the lead is the line's hub, drawn in the Lead column header.
  // C3: `hub` is `lead`, or the open chat that took over from a closed lead.
  const hub = run.hub
  const stations = hub ? run.rows.filter((row) => row.item.key !== hub.key) : run.rows
  return (
    <section className="hqmt-line" data-tone={hqPlusMetroLineTone(index)}>
      <header className="hqmt-line-h">
        <i className="hqmt-hub" aria-hidden="true" />
        <LineName run={run} actions={actions} />
        {hub ? null : (
          <span className="hqw-faint">{translate('auto.hqPlus.work.leadNotOpen', 'not open')}</span>
        )}
        {hub ? (
          <button
            type="button"
            className="hqp-pill hqmt-open-lead"
            onClick={() => actions.onOpen(hub)}
          >
            {translate('auto.hqPlus.metro.openLead', 'Lead chat')}
          </button>
        ) : null}
      </header>
      {stations.length === 0 ? (
        <p className="hqmt-empty">
          {translate('auto.hqPlus.metro.noStations', 'No chats on this line yet')}
        </p>
      ) : (
        // C3: the lead's header is the trunk; each chat is a branch leaving it (the CSS draws the fork).
        <div className="hqmt-branches">
          {stations.map((row) => (
            <StationRow key={row.item.key} row={row} actions={actions} />
          ))}
        </div>
      )}
    </section>
  )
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
      <div className="hqmt-legend">
        <span>
          <Ball mine late={false} />
          {translate('auto.hqPlus.metro.legendYou', 'your move')}
        </span>
        <span>
          <Ball mine={false} late={false} />
          {translate('auto.hqPlus.metro.legendBall', 'who moves next')}
        </span>
        <span>
          <Ball mine={false} late />
          {translate('auto.hqPlus.metro.legendLate', 'waiting over 30 min')}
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
        <div className="hqmt-map">
          <div className="hqmt-row hqmt-hd" aria-hidden="true">
            <span className="hqmt-c">{translate('auto.hqPlus.metro.you', 'You')}</span>
            <span className="hqmt-c">{translate('auto.hqPlus.metro.lead', 'Lead')}</span>
            <span>{translate('auto.hqPlus.work.col.chat', 'Chat')}</span>
            {HQ_PLUS_METRO_STAGES.map((stage) => (
              <span key={stage} className="hqmt-c">
                {stageLabel(stage)}
              </span>
            ))}
            <span>{translate('auto.hqPlus.work.col.status', 'Status')}</span>
          </div>
          {model.runs.map((run, index) => (
            <Line key={run.key} run={run} index={index} actions={actions} />
          ))}
        </div>
      )}
    </div>
  )
}
