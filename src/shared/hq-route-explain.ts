// Custom build (router v4 T1, owner 08.12): `orca hq route explain <slack link|key>` — one 👾's chain as
// the router saw it at the moment of the mark: each signal, the chat it points to, why, and how it ended.
import type { HqAnchorResolution } from './hq-router-anchor'

export type HqRouteExplainStep = {
  /** crumb / thread / bound / question / ref / topic — the router's signal classes, in its order. */
  signal: string
  /** The chat the signal points to (its live successor or Lead already followed); null = nothing. */
  candidate: string | null
  /** One line: what the signal rests on. */
  why: string
}

export type HqRouteExplainResult = {
  key: string
  found: boolean
  /** When the 👾 was routed (router_log), else the message's own time; null when neither is known. */
  at: number | null
  /** The thread the message is in (`slack:<channel>:<root ts>`), when the ledger saw it. */
  conversation: string | null
  author: string | null
  steps: HqRouteExplainStep[]
  /** What the router logged: its class, target, offers, auto class. Null when it never routed this key. */
  logged: {
    how: string
    target: string
    top: string[]
    auto: boolean
    autoClass: string | null
    chosen: string | null
    outcome: string | null
    reason: string | null
    /** The card's own «why», when the router kept the card's route. */
    why: string | null
  } | null
  /** Each chat the router sent it to, and whether that chat refused it (not mine). */
  sends: { chat: string; at: number; refused: string | null }[]
  /** The owner's answer: the target and the chosen chat are one work (same task chain). */
  sameWork: boolean | null
  /** Chat id → its name (address), for every id above. */
  names: Record<string, string>
  /** Router v4 T3b: the anchor resolver's hint logged at the mark — a hint, not the route. */
  anchor?: (HqAnchorResolution & { at: number }) | null
}

const SLACK_LINK = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/

/** The router_log key for a Slack link, a router key, an intake key or a bare note id; null otherwise. */
export function hqRouteExplainKey(input: string): string | null {
  const text = input.trim()
  const link = SLACK_LINK.exec(text)
  if (link) {
    return `slack:${link[1]}:${link[2]}.${link[3]}`
  }
  if (/^slack:[^:\s]+:\S+$/.test(text)) {
    return text
  }
  const intake = /^hq-intake:([A-Z0-9]+):(\d+\.\d+)$/.exec(text)
  if (intake) {
    return `slack:${intake[1]}:${intake[2]}`
  }
  const note = /^note:([0-9a-f-]{36})$/.exec(text)
  return note ? `slack:note:${note[1]}` : null
}

const clock = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** The chain as lines: signal → candidate → why, then what the router did and how it ended. */
export function formatHqRouteExplain(result: HqRouteExplainResult): string {
  const name = (id: string | null): string =>
    id
      ? id === 'new'
        ? 'new chat'
        : `${result.names[id] ?? id.slice(0, 8)} (${id.slice(0, 8)})`
      : '—'
  if (!result.found) {
    return `${result.key}: the router never saw this message, and the ledger has no such message.`
  }
  const lines = [
    `${result.key}${result.at ? `  ${clock(result.at)} UTC` : ''}${result.author ? `  from ${result.author}` : ''}`
  ]
  if (result.conversation) {
    lines.push(`thread  ${result.conversation}`)
  }
  lines.push('signals (as of the mark, in the router order):')
  for (const step of result.steps) {
    lines.push(`  ${step.signal.padEnd(8)} → ${name(step.candidate)}  · ${step.why}`)
  }
  const hint = result.anchor
  if (hint) {
    lines.push(
      hint.ok
        ? `  ${'anchor'.padEnd(8)} → ${name(hint.target)}${hint.revive ? ' (bring back)' : ''}  · ${hint.why}`
        : `  ${'anchor'.padEnd(8)} → —  · no answer (${hint.reason}): ${hint.why}`
    )
  }
  const log = result.logged
  if (!log) {
    lines.push('routed: never (no router_log row)')
    return lines.join('\n')
  }
  lines.push(
    `routed  ${log.how}${log.autoClass ? ` [${log.autoClass}]` : ''} → ${name(log.target)}${log.auto ? ' (sent by itself)' : ''}`
  )
  if (log.why) {
    lines.push(`  why  ${log.why}`)
  }
  const offers = log.top.filter((id) => id !== log.target)
  if (offers.length > 0) {
    lines.push(`  also offered  ${offers.map(name).join(', ')}`)
  }
  for (const send of result.sends) {
    lines.push(
      `  sent  ${name(send.chat)} ${clock(send.at)}${send.refused ? ` — refused: ${send.refused}` : ''}`
    )
  }
  const verdict =
    result.sameWork === null
      ? ''
      : result.sameWork
        ? ' — same work as routed ✓'
        : ' — another work ✗'
  lines.push(
    `outcome  ${log.outcome ?? 'open'}${log.reason ? ` (${log.reason})` : ''}${log.chosen ? `; owner chose ${name(log.chosen)}${verdict}` : ''}`
  )
  return lines.join('\n')
}
