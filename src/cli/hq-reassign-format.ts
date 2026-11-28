// Custom build (hq-lead-reassign): what `orca hq reassign` moved, kept, rewrote and told.
import { basename } from 'node:path'
import { quoteCliCommandArgument } from './arguments/shell-command-quote'
import {
  HQ_REASSIGN_NO_LEAD,
  type HqLeadReassignChat,
  type HqLeadReassignResult
} from '../shared/hq-chat-links'

/** A chat's thread, else its session id; `none` for no Lead (T13) — what --from and --to take. */
function ref(chat: HqLeadReassignChat | null): string {
  return chat ? (chat.address ?? chat.sessionId) : HQ_REASSIGN_NO_LEAD
}

function line(chat: HqLeadReassignChat): string {
  return `${ref(chat)}${chat.address ? ` (${chat.sessionId})` : ''}${chat.name ? ` — ${chat.name}` : ''}`
}

/** Custom build (hq-reassign-close, T4): what happens to the old Lead's tab. */
function oldLeadTabLine(result: HqLeadReassignResult): string | null {
  const old = result.from ? line(result.from) : null
  switch (result.oldLeadTab) {
    case 'would close':
      return `Would close tab of ${old} (History keeps it; --keep-old leaves it open)`
    case 'closed':
      return `Closed tab of ${old}; History keeps it (orca hq sessions --find, --revive)`
    case 'after turn':
      return `Tab of ${old} closes when its turn ends (10 min at most); History keeps it`
    case 'kept':
      return `Kept tab of ${old} open (--keep-old)`
    case 'not closed':
      return `Tab of ${old} did NOT close — close it by hand`
    default:
      return null
  }
}

export function formatHqReassign(result: HqLeadReassignResult): string {
  const from = ref(result.from)
  const to = ref(result.to)
  const span = !result.from
    ? `that had no Lead to ${to}`
    : !result.to
      ? `of ${from} back to no Lead`
      : `from ${from} to ${to}`
  const out: string[] = []
  if (result.moved.length === 0) {
    out.push(
      result.from
        ? `Nothing to move: no open chat of ${from} goes to ${to}.`
        : `Nothing to move to ${to}.`
    )
  } else {
    out.push(
      result.dryRun
        ? `Would move ${result.moved.length} chat(s) ${span} (dry run, nothing changed):`
        : `Moved ${result.moved.length} chat(s) ${span}:`
    )
    for (const chat of result.moved) {
      // D1: a chat moved without a notice says why, in a dry run too — the Lead sees what stays asleep.
      if (chat.quiet) {
        out.push(`  ${line(chat)} — skipped (${chat.quiet}): record only, not told`)
        continue
      }
      out.push(
        `  ${line(chat)}${result.dryRun ? '' : chat.told ? ' — told' : result.from && result.to ? ' — not told (closed or busy); the forward still reaches the new Lead' : ' — not told (closed or busy)'}`
      )
    }
  }
  if (result.kept.length > 0) {
    out.push(result.from ? 'Kept with the old Lead:' : 'Not moved:')
    for (const chat of result.kept) {
      // D1 (retro 2a): a closed chat says it was skipped — nothing reopened it.
      out.push(`  ${line(chat)} — ${chat.why === 'closed' ? 'skipped (closed)' : chat.why}`)
    }
  }
  if (result.plans.length > 0) {
    out.push(
      `${result.dryRun ? 'Would rewrite' : 'Rewrote'} «Lead chat:» in: ${result.plans.join(', ')}`
    )
  }
  const oldTab = oldLeadTabLine(result)
  if (oldTab) {
    out.push(oldTab)
  }
  if (!result.dryRun && result.moved.length > 0) {
    const held = result.heldHandedOver > 0 ? `, with ${result.heldHandedOver} held message(s)` : ''
    const newLead = result.toldNewLead ? 'told' : 'NOT told (send it the list yourself)'
    const closes = result.oldLeadTab === 'closed' || result.oldLeadTab === 'after turn'
    const oldLead = result.toldOldLead
      ? 'told'
      : closes
        ? 'not told (its tab closes)'
        : 'not told (closed)'
    const told = [
      result.to ? `New Lead ${newLead}${held}` : null,
      result.from ? `${result.to ? 'old' : 'Old'} Lead ${oldLead}` : null
    ]
    out.push(`${told.filter(Boolean).join('; ')}.`)
    // Why quoted: a plan named «2026-11-19 Billing.md» would split into two arguments when pasted.
    // Why --plans: --chats alone leaves the plan lines a whole team's move rewrote with the new Lead.
    const plans =
      result.plans.length > 0
        ? ` --plans ${quoteCliCommandArgument(result.plans.map((plan) => basename(plan)).join(','))}`
        : ''
    // Why (T4): the undo hands the chats back to a closed tab; it has to be open to hear their reports.
    const reopen = closes ? ` (first bring ${from} back: orca chat send ${from} "…" --revive)` : ''
    out.push(
      `Undo: orca hq reassign --from ${to} --to ${from} --chats ${result.moved.map(ref).join(',')}${plans}${reopen}`
    )
  }
  return out.join('\n')
}
