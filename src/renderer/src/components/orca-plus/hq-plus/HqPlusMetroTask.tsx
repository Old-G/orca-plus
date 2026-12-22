// Custom build (C3b, owner 30.11 «как в Артефакте»): one chat of a Metro line, drawn as the v3 mock-up
// draws a task — see HqPlusMetro.tsx.
import { translate } from '@/i18n/i18n'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import { hqPlusMrOf } from './hq-plus-work-view'
import { lastReportOf, type HqPlusWorkActions } from './HqPlusWork'
import {
  HQ_PLUS_METRO_STAGES,
  HQ_PLUS_METRO_X as X,
  hqPlusMetroCode,
  hqPlusMetroStop
} from './hq-plus-metro-model'
import { useHqPlusChatChip } from './use-hq-plus-chat-chip'

const TONE: Record<string, string> = {
  done: 'var(--hqp-green)',
  needs: 'var(--hqp-amber)',
  blocked: 'var(--hqp-red)'
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Enter/Space on a focused SVG button, as on a real one. */
export function pressable(label: string, onPress: () => void): React.SVGProps<SVGGElement> {
  return {
    className: 'hqmt-hit',
    tabIndex: 0,
    role: 'button',
    'aria-label': label,
    onClick: onPress,
    onKeyDown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onPress()
      }
    }
  }
}

/** Where the ball sits and its colour: at «You», on the lead's ring, or right of the train for a person. */
function ballAt(
  holder: 'you' | 'lead' | 'person',
  at: number,
  width: number,
  y: number,
  trunk: number
): [number, number, string] {
  return holder === 'you'
    ? [X.you, y, 'var(--hqp-amber)']
    : holder === 'lead'
      ? [X.lead, trunk, 'var(--hqp-fg)']
      : [at + width / 2 + 40, y, 'var(--hqp-violet)']
}

/**
 * One chat of a line, as the mock-up draws a task: a branch from the lead's hub to its row, the stations,
 * the train (its code) at the station reached, and the ball with whoever moves next. Drawn in three
 * layers — `base` under everything, `link` (the ball's flow line) over all branches, `top` (train, ball) over
 * all flow lines.
 */
export function HqPlusMetroTask({
  row,
  y,
  trunk,
  tone,
  layer,
  actions
}: {
  row: HqPlusTreeRow
  y: number
  trunk: number
  tone: string
  layer: 'base' | 'link' | 'top'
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
  const { code, caption } = hqPlusMetroCode(title)
  const at = X[stop.stage]
  const reached = HQ_PLUS_METRO_STAGES.indexOf(stop.stage)
  const open = (): void => actions.onOpen(item)
  const width = Math.max(34, code.length * 7.4 + 16)
  if (layer === 'link') {
    // The ball's flow line, as the mock-up draws it: under every train, a curve back to the lead's ring.
    if (stop.holder !== 'you' && stop.holder !== 'lead' && stop.holder !== 'person') {
      return <g />
    }
    const [bx, by, color] = ballAt(stop.holder, at, width, y, trunk)
    const [d, strokeWidth, opacity] =
      stop.holder === 'you'
        ? [`M${at - width / 2},${y} L${bx + 12},${by}`, 2, 0.85]
        : stop.holder === 'lead'
          ? // Along the row back to Worker, then the branch's own curve to the ring — never across other
            // branches, even from a train far down the row (the mock-up's curve, kept for any station).
            [
              `M${at - width / 2},${y} L${X.work},${y} C${X.work - 110},${y} ${bx + 110},${by} ${bx + 12},${by}`,
              1.8,
              0.7
            ]
          : [`M${at + width / 2},${y} L${bx - 8},${by}`, 2, 1]
    return (
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        opacity={opacity}
        className="hqmt-flow"
      />
    )
  }
  if (layer === 'base') {
    const age = item.sortAt ? hqPlusShortAge(item.sortAt, actions.now) : ''
    const who =
      stop.holder === 'you'
        ? translate('auto.hqPlus.metro.whoYou', 'your move')
        : stop.holder === 'lead'
          ? translate('auto.hqPlus.metro.whoLead', 'lead’s move')
          : stop.holder === 'person'
            ? translate('auto.hqPlus.metro.waitsFor', 'Waits for {{who}}', {
                who: waitsOn?.who ?? translate('auto.hqPlus.side.someone', 'someone')
              })
            : stop.holder === 'chat'
              ? translate('auto.hqPlus.metro.whoChat', 'works on its own')
              : translate('auto.hqPlus.metro.whoNone', 'idle')
    const state = (
      stop.report === 'needs'
        ? 'NEEDS DECISION'
        : stop.report
          ? stop.report.toUpperCase()
          : (chip?.label ?? translate('auto.hqPlus.side.nothing', 'Idle'))
    ).toUpperCase()
    return (
      // The whole row opens the chat, as the old Metro's row button did; keyboard focus stays on the train.
      <g data-holder={stop.holder} className="hqmt-row" onClick={open}>
        <path
          d={`M${X.lead},${trunk} C${X.lead + 110},${trunk} ${X.work - 110},${y} ${X.work},${y}`}
          fill="none"
          stroke={tone}
          strokeWidth={4}
        />
        <line x1={X.work} x2={at} y1={y} y2={y} stroke={tone} strokeWidth={4} />
        {X.done > at ? (
          <line x1={at} x2={X.done} y1={y} y2={y} className="hqmt-ahead" strokeWidth={2.5} />
        ) : null}
        {HQ_PLUS_METRO_STAGES.map((stage, index) => (
          <circle
            key={stage}
            cx={X[stage]}
            cy={y}
            r={6}
            fill={index <= reached ? tone : 'var(--hqp-bg)'}
            stroke={index <= reached ? tone : 'var(--hqp-faint)'}
            strokeWidth={2}
          />
        ))}
        <text x={X.work + 18} y={y - 14} className="hqmt-cap">
          <title>{report ?? title}</title>
          {clip(caption, 72)}
        </text>
        <text
          x={X.state}
          y={y + 4}
          className="hqmt-state"
          fill={(stop.report && TONE[stop.report]) || 'var(--hqp-faint)'}
        >
          {clip(state, 18)}
        </text>
        <text x={X.state} y={y + 19} className="hqmt-who">
          {clip(age ? `${who} · ${age}` : who, 26)}
        </text>
      </g>
    )
  }
  const picked = actions.picked === item.key
  const done = stop.stage === 'done' && stop.holder === 'none'
  let ball: React.JSX.Element | null = null
  if (stop.holder === 'chat') {
    ball = (
      <circle
        cx={at + width / 2 - 1}
        cy={y - 10}
        r={6}
        className="hqmt-spin"
        fill="var(--hqp-bg)"
        stroke="var(--hqp-fg)"
        strokeWidth={2.4}
        strokeDasharray="9 4"
      />
    )
  } else if (stop.holder === 'you' || stop.holder === 'lead' || stop.holder === 'person') {
    const [bx, by, color] = ballAt(stop.holder, at, width, y, trunk)
    ball = (
      <>
        {stop.late ? (
          <circle cx={bx} cy={by} r={11} fill="none" stroke="var(--hqp-red)" strokeWidth={2.2} />
        ) : null}
        <circle cx={bx} cy={by} r={7} fill={color} opacity={0.5} className="hqmt-halo" />
        <circle cx={bx} cy={by} r={7} fill={color} stroke="var(--hqp-bg)" strokeWidth={1.5} />
        {stop.holder === 'person' ? (
          <text x={bx + 12} y={by + 4} className="hqmt-person">
            {waitsOn?.who ?? translate('auto.hqPlus.side.someone', 'someone')}
          </text>
        ) : null}
      </>
    )
  }
  return (
    <g {...pressable(`${code} · ${caption}`, open)} data-picked={picked ? 'true' : undefined}>
      {ball}
      {done ? (
        <>
          <circle
            cx={at}
            cy={y}
            r={11}
            fill="var(--hqp-green)"
            stroke="var(--hqp-bg)"
            strokeWidth={2}
          />
          <path
            d={`M${at - 5},${y} l3.5,3.5 l6,-7`}
            fill="none"
            stroke="var(--hqp-bg)"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <text x={at + 16} y={y + 4} className="hqmt-code" fill={tone}>
            {code}
          </text>
        </>
      ) : (
        <>
          <rect
            x={at - width / 2}
            y={y - 11}
            width={width}
            height={22}
            rx={11}
            fill={tone}
            className="hqmt-train"
          />
          <text x={at} y={y + 4} textAnchor="middle" className="hqmt-code" fill="var(--hqp-bg)">
            {code}
          </text>
        </>
      )}
    </g>
  )
}
